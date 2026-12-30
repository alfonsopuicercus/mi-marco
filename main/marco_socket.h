#pragma once

#include <stdbool.h>
#include <string.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MARCO_SOCKET_MESSAGE_MAX 1024
#define MARCO_SOCKET_HOST_CAPACITY (sizeof("mi-marco..workers.dev") + 63)

// A single lowercase DNS label identifies the account. Accept the canonical
// HTTPS frame URL only, without credentials, port, query, or alternate paths.
// Passing NULL for host validates the URL without copying its hostname.
static inline bool marco_socket_host_from_url(const char *url, char *host)
{
    static const char prefix[] = "https://mi-marco.";
    static const char suffix[] = ".workers.dev/frame";
    if (!url || strncmp(url, prefix, sizeof(prefix) - 1) != 0) {
        return false;
    }
    const char *label = url + sizeof(prefix) - 1;
    size_t n = strspn(label, "abcdefghijklmnopqrstuvwxyz0123456789-");
    if (n == 0 || n > 63 || label[0] == '-' || label[n - 1] == '-' ||
        strcmp(label + n, suffix) != 0) {
        return false;
    }
    if (host) {
        size_t length = sizeof("mi-marco..workers.dev") - 1 + n;
        memcpy(host, url + sizeof("https://") - 1, length);
        host[length] = 0;
    }
    return true;
}

// Called in the WebSocket task with a temporary NUL-terminated text message.
// Copy to a queue without blocking. Do not call the socket API from here.
typedef void (*marco_socket_callback_t)(const char *message);

// One owner starts/stops the transport. A successful start means retries are
// running. The URL and token are copied before the caller returns.
bool marco_socket_start(const char *frame_url, const char *token, marco_socket_callback_t callback);
void marco_socket_stop(void);

// Sends a single text frame. Returns false while offline or after a short write.
bool marco_socket_send(const char *msg);

#ifdef __cplusplus
}
#endif
