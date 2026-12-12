/* fpgst.c: the native half of the gstreamer package's Android engine (GstNativeEngine.java).
 * One streaming session: a pipeline from a launch description (fixed element names and numbers only, see GstSpec.launch), the URL
 * set on the sink's property (never part of the description), a bus thread that reports live, one stats call a second and
 * failures. Links against libgstreamer_android.so; the URL is kept out of every message it reports. */
#include <android/log.h>
#include <gst/gst.h>
#include <jni.h>
#include <pthread.h>
#include <string.h>

#define TAG "fpgst"

typedef struct {
  GstElement *pipeline;
  GstElement *sink;
  GstElement *vparse;
  GstElement *aenc;
  volatile gint muted;
  gchar *url;
  JavaVM *vm;
  jobject engine;
  jmethodID on_live, on_stats, on_failed;
  pthread_t thread;
  gint64 bytes;
  gint frames;
  volatile gint stop;
} Session;

static JavaVM *g_vm;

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
  if (g_str_has_prefix (name, "amcvidenc") || g_str_has_prefix (name, "voaacenc"))
    return "encoder_failed";
  if (g_str_has_prefix (name, "ahcsrc") || g_str_has_prefix (name, "openslessrc"))
    return "source_failed";
  if (msg->src == GST_OBJECT (s->sink) || g_str_has_prefix (name, "out"))
    return "connection_failed";
  if (err->domain == GST_RESOURCE_ERROR)
    return "connection_failed";
  return "failed";
}

static void
report_failed (Session * s, JNIEnv * env, const gchar * code, const gchar * text)
{
  jstring jc = (*env)->NewStringUTF (env, code);
  jstring jm = (*env)->NewStringUTF (env, text);
  (*env)->CallVoidMethod (env, s->engine, s->on_failed, jc, jm);
  (*env)->DeleteLocalRef (env, jc);
  (*env)->DeleteLocalRef (env, jm);
}

static void *
bus_thread (void *data)
{
  Session *s = data;
  JNIEnv *env = NULL;
  GstBus *bus = gst_element_get_bus (s->pipeline);
  gboolean live = FALSE;
  gint64 last = g_get_monotonic_time ();
  gint last_frames = 0;
  gint64 sent = 0;

  (*s->vm)->AttachCurrentThread (s->vm, &env, NULL);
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
              (*env)->CallVoidMethod (env, s->engine, s->on_live);
            }
          }
          break;
        case GST_MESSAGE_ERROR:{
          GError *err = NULL;
          gchar *dbg = NULL;
          gchar *text;
          gst_message_parse_error (msg, &err, &dbg);
          text = scrub (s, err ? err->message : NULL);
          report_failed (s, env, failure_code (s, msg, err), text);
          g_free (text);
          g_free (dbg);
          g_clear_error (&err);
          gst_message_unref (msg);
          goto done;
        }
        case GST_MESSAGE_EOS:
          report_failed (s, env, "connection_failed", "the server closed the stream");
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
      sent = __atomic_load_n (&s->bytes, __ATOMIC_RELAXED);
      (*env)->CallVoidMethod (env, s->engine, s->on_stats, (jlong) sent, (jdouble) fps);
      last = now;
      last_frames = frames;
    }
  }
done:
  gst_object_unref (bus);
  (*s->vm)->DetachCurrentThread (s->vm);
  return NULL;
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
throw_state (JNIEnv * env, const char *text)
{
  jclass c = (*env)->FindClass (env, "java/lang/IllegalStateException");
  if (c)
    (*env)->ThrowNew (env, c, text);
}

JNIEXPORT jstring JNICALL
Java_com_app_myappname_firstparty_gstreamer_GstNativeEngine_nativeFindH264Encoder (JNIEnv * env, jclass cls)
{
  GList *all = gst_element_factory_list_get_elements (GST_ELEMENT_FACTORY_TYPE_VIDEO_ENCODER, GST_RANK_NONE);
  gchar *best = NULL;
  for (GList * l = all; l; l = l->next) {
    const gchar *name = GST_OBJECT_NAME (l->data);
    gchar *low;
    if (!g_str_has_prefix (name, "amcvidenc-"))
      continue;
    low = g_ascii_strdown (name, -1);
    if (strstr (low, "avc") || strstr (low, "h264")) {
      gboolean soft = strstr (low, "google") || strstr (low, "android") || strstr (low, "sw");
      if (!best || (!soft && strstr (best, "google")))
        g_free (best), best = g_strdup (name);
    }
    g_free (low);
  }
  gst_plugin_feature_list_free (all);
  if (!best)
    return NULL;
  {
    jstring r = (*env)->NewStringUTF (env, best);
    g_free (best);
    return r;
  }
}

JNIEXPORT jlong JNICALL
Java_com_app_myappname_firstparty_gstreamer_GstNativeEngine_nativeStart (JNIEnv * env, jobject self, jstring jlaunch, jstring jprop,
    jstring jurl)
{
  const char *launch = (*env)->GetStringUTFChars (env, jlaunch, NULL);
  const char *prop = (*env)->GetStringUTFChars (env, jprop, NULL);
  const char *url = (*env)->GetStringUTFChars (env, jurl, NULL);
  GError *err = NULL;
  Session *s = g_new0 (Session, 1);
  jclass cls;
  GstStateChangeReturn ret;

  /* With a missing element gst_parse_launch still returns a partial pipeline and sets the error: refuse both. */
  s->pipeline = gst_parse_launch (launch, &err);
  if (!s->pipeline || err) {
    throw_state (env, "the pipeline could not be built");
    g_clear_error (&err);
    goto fail;
  }
  g_clear_error (&err);
  s->sink = gst_bin_get_by_name (GST_BIN (s->pipeline), "out");
  if (!s->sink) {
    throw_state (env, "the pipeline has no sink");
    goto fail;
  }
  s->url = g_strdup (url);
  g_object_set (s->sink, prop, url, NULL);
  {
    GstIterator *it = gst_element_iterate_sink_pads (s->sink);
    GValue v = G_VALUE_INIT;
    while (gst_iterator_next (it, &v) == GST_ITERATOR_OK) {
      GstPad *pad = g_value_get_object (&v);
      gst_pad_add_probe (pad, GST_PAD_PROBE_TYPE_BUFFER, count_bytes, s, NULL);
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
  s->vm = g_vm;
  s->engine = (*env)->NewGlobalRef (env, self);
  cls = (*env)->GetObjectClass (env, self);
  s->on_live = (*env)->GetMethodID (env, cls, "onNativeLive", "()V");
  s->on_stats = (*env)->GetMethodID (env, cls, "onNativeStats", "(JD)V");
  s->on_failed = (*env)->GetMethodID (env, cls, "onNativeFailed", "(Ljava/lang/String;Ljava/lang/String;)V");
  ret = gst_element_set_state (s->pipeline, GST_STATE_PLAYING);
  if (ret == GST_STATE_CHANGE_FAILURE) {
    throw_state (env, "the pipeline could not start");
    (*env)->DeleteGlobalRef (env, s->engine);
    goto fail;
  }
  pthread_create (&s->thread, NULL, bus_thread, s);
  (*env)->ReleaseStringUTFChars (env, jlaunch, launch);
  (*env)->ReleaseStringUTFChars (env, jprop, prop);
  (*env)->ReleaseStringUTFChars (env, jurl, url);
  return (jlong) (intptr_t) s;

fail:
  (*env)->ReleaseStringUTFChars (env, jlaunch, launch);
  (*env)->ReleaseStringUTFChars (env, jprop, prop);
  (*env)->ReleaseStringUTFChars (env, jurl, url);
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
  return 0;
}

JNIEXPORT void JNICALL
Java_com_app_myappname_firstparty_gstreamer_GstNativeEngine_nativeStop (JNIEnv * env, jobject self, jlong handle)
{
  Session *s = (Session *) (intptr_t) handle;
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
  (*env)->DeleteGlobalRef (env, s->engine);
  g_free (s->url);
  g_free (s);
}

JNIEXPORT jint JNICALL
JNI_OnLoad (JavaVM * vm, void *reserved)
{
  g_vm = vm;
  return JNI_VERSION_1_6;
}

JNIEXPORT jboolean JNICALL
Java_com_app_myappname_firstparty_gstreamer_GstNativeEngine_nativeSet (JNIEnv * env, jobject self, jlong handle, jstring jelement,
    jstring jprop, jstring jvalue)
{
  const char *element = (*env)->GetStringUTFChars (env, jelement, NULL);
  const char *prop = (*env)->GetStringUTFChars (env, jprop, NULL);
  const char *value = (*env)->GetStringUTFChars (env, jvalue, NULL);
  int ok = set_on ((Session *) (intptr_t) handle, element, prop, value);
  (*env)->ReleaseStringUTFChars (env, jelement, element);
  (*env)->ReleaseStringUTFChars (env, jprop, prop);
  (*env)->ReleaseStringUTFChars (env, jvalue, value);
  return ok ? JNI_TRUE : JNI_FALSE;
}
