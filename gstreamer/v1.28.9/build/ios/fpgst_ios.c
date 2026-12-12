/* fpgst_ios.c: the iOS engine of the gstreamer package, the C twin of fpgst.c (Android, JNI). Same pipeline, same probes, same
 * bus thread and the same failure codes; callbacks instead of JNI calls. Links to GStreamer.framework (a dynamic framework). */
#include "FPGstEngine.h"

#include <gst/gst.h>
#include <gio/gio.h>
#include <pthread.h>
#include <string.h>

/* The plugins of tests/plugins.json (ios), registered by plugins.c of the framework build. */
extern void fpgst_register_plugins (void);
extern void g_io_openssl_load (gpointer data);

typedef struct {
  GstElement *pipeline;
  GstElement *sink;
  GstElement *vparse;
  GstElement *aenc;
  volatile gint muted;
  gchar *url;
  fpgst_live_cb live;
  fpgst_stats_cb stats;
  fpgst_failed_cb failed;
  void *ctx;
  pthread_t thread;
  gint64 bytes;
  gint frames;
  volatile gint stop;
} Session;

static GstPadProbeReturn
count_bytes (GstPad * pad, GstPadProbeInfo * info, gpointer data)
{
  Session *s = data;
  GstBuffer *b = GST_PAD_PROBE_INFO_BUFFER (info);
  if (b)
    __atomic_fetch_add (&s->bytes, (gint64) gst_buffer_get_size (b), __ATOMIC_RELAXED);
  return GST_PAD_PROBE_OK;
}

static GstPadProbeReturn
count_frames (GstPad * pad, GstPadProbeInfo * info, gpointer data)
{
  Session *s = data;
  g_atomic_int_inc (&s->frames);
  return GST_PAD_PROBE_OK;
}

/* A message without the URL (the stream key is part of it), at most 400 bytes. */
static gchar *
scrub (const Session * s, const gchar * text)
{
  gchar *out;
  gchar **parts;
  if (!text)
    return g_strdup ("");
  parts = g_strsplit (text, s->url, -1);
  out = g_strjoinv ("(url)", parts);
  g_strfreev (parts);
  if (strlen (out) > 400)
    out[400] = 0;
  return out;
}

static const gchar *
failure_code (const Session * s, GstMessage * msg, const GError * err)
{
  const gchar *name = GST_OBJECT_NAME (msg->src);
  if (g_str_has_prefix (name, "vtenc") || g_str_has_prefix (name, "voaacenc"))
    return "encoder_failed";
  if (g_str_has_prefix (name, "avfvideosrc") || g_str_has_prefix (name, "osxaudiosrc"))
    return "source_failed";
  if (msg->src == GST_OBJECT (s->sink) || g_str_has_prefix (name, "out"))
    return "connection_failed";
  if (err->domain == GST_RESOURCE_ERROR)
    return "connection_failed";
  return "failed";
}

static void *
bus_thread (void *data)
{
  Session *s = data;
  GstBus *bus = gst_element_get_bus (s->pipeline);
  gboolean live = FALSE;
  gint64 last = g_get_monotonic_time ();
  gint last_frames = 0;

  while (!g_atomic_int_get (&s->stop)) {
    GstMessage *msg = gst_bus_timed_pop_filtered (bus, 200 * GST_MSECOND,
        GST_MESSAGE_ERROR | GST_MESSAGE_EOS | GST_MESSAGE_STATE_CHANGED);
    if (msg) {
      switch (GST_MESSAGE_TYPE (msg)) {
        case GST_MESSAGE_STATE_CHANGED:
          if (GST_MESSAGE_SRC (msg) == GST_OBJECT (s->pipeline) && !live) {
            GstState old, now, pending;
            gst_message_parse_state_changed (msg, &old, &now, &pending);
            if (now == GST_STATE_PLAYING) {
              live = TRUE;
              s->live (s->ctx);
            }
          }
          break;
        case GST_MESSAGE_ERROR:{
          GError *err = NULL;
          gchar *dbg = NULL;
          gchar *text;
          gst_message_parse_error (msg, &err, &dbg);
          text = scrub (s, err ? err->message : NULL);
          s->failed (s->ctx, failure_code (s, msg, err), text);
          g_free (text);
          g_free (dbg);
          g_clear_error (&err);
          gst_message_unref (msg);
          goto done;
        }
        case GST_MESSAGE_EOS:
          s->failed (s->ctx, "connection_failed", "the server closed the stream");
          gst_message_unref (msg);
          goto done;
        default:
          break;
      }
      gst_message_unref (msg);
    }
    if (live && g_get_monotonic_time () - last >= G_USEC_PER_SEC) {
      gint64 now = g_get_monotonic_time ();
      gint frames = g_atomic_int_get (&s->frames);
      gdouble fps = s->vparse ? (frames - last_frames) * (gdouble) G_USEC_PER_SEC / (now - last) : -1.0;
      s->stats (s->ctx, __atomic_load_n (&s->bytes, __ATOMIC_RELAXED), fps);
      last = now;
      last_frames = frames;
    }
  }
done:
  gst_object_unref (bus);
  return NULL;
}

int
fpgst_init (const char *ca_bundle_path)
{
  static gsize once = 0;
  if (g_once_init_enter (&once)) {
    gst_init (NULL, NULL);
    fpgst_register_plugins ();
    g_io_openssl_load (NULL);
    if (ca_bundle_path) {
      GTlsBackend *backend = g_tls_backend_get_default ();
      GError *error = NULL;
      GTlsDatabase *db = backend ? g_tls_file_database_new (ca_bundle_path, &error) : NULL;
      if (db) {
        g_tls_backend_set_default_database (backend, db);
        g_object_unref (db);
      }
      g_clear_error (&error);
    }
    g_once_init_leave (&once, 1);
  }
  return gst_is_initialized () ? 1 : 0;
}

/* FC41: silence the microphone without a gap in the stream: the buffers keep their timing, their samples (S16 from audioconvert)
 * become zero. */
static GstPadProbeReturn
mute_audio (GstPad * pad, GstPadProbeInfo * info, gpointer data)
{
  Session *s = data;
  GstBuffer *b;
  GstMapInfo map;
  if (!g_atomic_int_get (&s->muted))
    return GST_PAD_PROBE_OK;
  b = gst_buffer_make_writable (GST_PAD_PROBE_INFO_BUFFER (info));
  GST_PAD_PROBE_INFO_DATA (info) = b;
  if (gst_buffer_map (b, &map, GST_MAP_WRITE)) {
    memset (map.data, 0, map.size);
    gst_buffer_unmap (b, &map);
  }
  return GST_PAD_PROBE_OK;
}

/* FC41: a live change to an element the package names (cam, venc, aenc), or the mute flag ("aenc", "fp-mute"). 1 when set. */
static int
set_on (Session * s, const char *element, const char *property, const char *value)
{
  GstElement *e;
  if (!s || !element || !property || !value)
    return 0;
  if (!strcmp (element, "aenc") && !strcmp (property, "fp-mute")) {
    if (!s->aenc)
      return 0;
    g_atomic_int_set (&s->muted, !strcmp (value, "true"));
    return 1;
  }
  if (strcmp (element, "venc") && strcmp (element, "cam") && strcmp (element, "aenc"))
    return 0;
  e = gst_bin_get_by_name (GST_BIN (s->pipeline), element);
  if (!e)
    return 0;
  if (!g_object_class_find_property (G_OBJECT_GET_CLASS (e), property)) {
    gst_object_unref (e);
    return 0;
  }
  gst_util_set_object_arg (G_OBJECT (e), property, value);
  gst_object_unref (e);
  return 1;
}

static void
fail (char *error, size_t len, const char *text)
{
  if (error && len)
    g_strlcpy (error, text, len);
}

void *
fpgst_start (const char *launch, const char *prop, const char *url, fpgst_live_cb live, fpgst_stats_cb stats, fpgst_failed_cb failed,
    void *ctx, char *error, size_t error_len)
{
  GError *err = NULL;
  Session *s = g_new0 (Session, 1);

  /* With a missing element gst_parse_launch still returns a partial pipeline and sets the error: refuse both. */
  s->pipeline = gst_parse_launch (launch, &err);
  if (!s->pipeline || err) {
    /* The parser's message names an element or a property of the launch text, which never holds the URL. */
    if (error && error_len)
      g_snprintf (error, error_len, "the pipeline could not be built: %s", err ? err->message : "no pipeline");
    g_clear_error (&err);
    goto bad;
  }
  s->sink = gst_bin_get_by_name (GST_BIN (s->pipeline), "out");
  if (!s->sink) {
    fail (error, error_len, "the pipeline has no sink");
    goto bad;
  }
  s->url = g_strdup (url);
  s->live = live;
  s->stats = stats;
  s->failed = failed;
  s->ctx = ctx;
  g_object_set (s->sink, prop, url, NULL);
  {
    GstIterator *it = gst_element_iterate_sink_pads (s->sink);
    GValue v = G_VALUE_INIT;
    while (gst_iterator_next (it, &v) == GST_ITERATOR_OK) {
      gst_pad_add_probe (g_value_get_object (&v), GST_PAD_PROBE_TYPE_BUFFER, count_bytes, s, NULL);
      g_value_reset (&v);
    }
    g_value_unset (&v);
    gst_iterator_free (it);
  }
  s->vparse = gst_bin_get_by_name (GST_BIN (s->pipeline), "vparse");
  if (s->vparse) {
    GstPad *pad = gst_element_get_static_pad (s->vparse, "src");
    gst_pad_add_probe (pad, GST_PAD_PROBE_TYPE_BUFFER, count_frames, s, NULL);
    gst_object_unref (pad);
  }
  s->aenc = gst_bin_get_by_name (GST_BIN (s->pipeline), "aenc");
  if (s->aenc) {
    GstPad *pad = gst_element_get_static_pad (s->aenc, "sink");
    gst_pad_add_probe (pad, GST_PAD_PROBE_TYPE_BUFFER, mute_audio, s, NULL);
    gst_object_unref (pad);
  }
  if (gst_element_set_state (s->pipeline, GST_STATE_PLAYING) == GST_STATE_CHANGE_FAILURE) {
    fail (error, error_len, "the pipeline could not start");
    goto bad;
  }
  pthread_create (&s->thread, NULL, bus_thread, s);
  return s;

bad:
  if (s->pipeline) {
    gst_element_set_state (s->pipeline, GST_STATE_NULL);
    if (s->sink)
      gst_object_unref (s->sink);
    if (s->vparse)
      gst_object_unref (s->vparse);
    if (s->aenc)
      gst_object_unref (s->aenc);
    gst_object_unref (s->pipeline);
  }
  g_free (s->url);
  g_free (s);
  return NULL;
}

void
fpgst_stop (void *session)
{
  Session *s = session;
  if (!s)
    return;
  g_atomic_int_set (&s->stop, 1);
  pthread_join (s->thread, NULL);
  gst_element_set_state (s->pipeline, GST_STATE_NULL);
  gst_object_unref (s->sink);
  if (s->vparse)
    gst_object_unref (s->vparse);
  if (s->aenc)
    gst_object_unref (s->aenc);
  gst_object_unref (s->pipeline);
  g_free (s->url);
  g_free (s);
}

int
fpgst_set (void *session, const char *element, const char *property, const char *value)
{
  return set_on (session, element, property, value);
}
