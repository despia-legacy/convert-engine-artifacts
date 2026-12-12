/* FPGstEngine.h: the C interface of the gstreamer package's iOS engine (inside GStreamer.framework, the one dynamic
 * framework). One streaming session at a time is the caller's rule. Callbacks come from the session's bus thread. */
#ifndef FPGSTENGINE_H
#define FPGSTENGINE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*fpgst_live_cb) (void *ctx);
typedef void (*fpgst_stats_cb) (void *ctx, int64_t bytes_sent, double video_fps);
typedef void (*fpgst_failed_cb) (void *ctx, const char *code, const char *message);

/* Starts GStreamer once: gst_init, the plugins of the package's list, and the TLS database from the CA bundle at ca_bundle_path
 * (NULL: none). Returns 1 when GStreamer is ready. */
int fpgst_init (const char *ca_bundle_path);

/* Builds and starts a pipeline from a launch description of fixed element names and numbers; the URL is set on the sink named
 * "out", property url_property, and never appears in the description. Returns a session, or NULL with a message in error. */
void *fpgst_start (const char *launch, const char *url_property, const char *url, fpgst_live_cb live, fpgst_stats_cb stats,
    fpgst_failed_cb failed, void *ctx, char *error, size_t error_len);

/* Stops and frees a session; callbacks stop before it returns. */
void fpgst_stop (void *session);

/* FC41: changes a property of a named element of a running session (cam, venc, aenc; the value as gst-launch would read it), or
 * mutes the microphone with element "aenc", property "fp-mute", value "true" or "false". Returns 1 when set. */
int fpgst_set (void *session, const char *element, const char *property, const char *value);

#ifdef __cplusplus
}
#endif
#endif
