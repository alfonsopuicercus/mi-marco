#include "marco_socket.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

#define AUTH_PREFIX "auth:"
#define TOKEN_CAPACITY 512

// Only plain text frames. A single FIN frame can arrive in several TCP reads.
// Reject fragments, missing chunks, binary/control frames and embedded NULs.
typedef struct {
    int used;
    int total;
    char data[MARCO_SOCKET_MESSAGE_MAX + 1];
} incoming_t;

static const char *accept_text(incoming_t *frame, bool fin, int opcode, int total, int offset,
                               const char *data, int length)
{
    if (offset == 0) {
        frame->used = 0;
        frame->total = total;
    }
    if (!fin || opcode != 1 || total < 1 || total > MARCO_SOCKET_MESSAGE_MAX ||
        total != frame->total || offset != frame->used || !data || length <= 0 ||
        length > total - offset || memchr(data, 0, length)) {
        frame->used = frame->total = 0;
        return NULL;
    }
    memcpy(frame->data + offset, data, length);
    frame->used += length;
    if (frame->used != total) {
        return NULL;
    }
    frame->data[total] = '\0';
    frame->used = frame->total = 0;
    return frame->data;
}

static bool valid_token(const char *token)
{
    if (!token || !*token) {
        return false;
    }
    for (size_t i = 0; token[i]; ++i) {
        if (i >= TOKEN_CAPACITY - 1 || token[i] < '!' || token[i] > '~') {
            return false;
        }
    }
    return true;
}

static unsigned retry_delay(unsigned seconds)
{
    return seconds >= 30 ? 60 : seconds * 2;
}

#ifndef MARCO_SOCKET_HOST_TEST
#include "esp_crt_bundle.h"
#include "esp_timer.h"
#include "esp_websocket_client.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "wifi_manager.h"
#endif

// The client follows HTTP redirects and reuses request headers. Keep the token
// out of HTTP entirely. Each handle is allowed exactly one dial. A Location
// header or another BEFORE_CONNECT event permanently disqualifies this handle.
enum {
    DIAL = 1 << 0,
    OPEN = 1 << 1,
    DOWN = 1 << 2,
    AUTH = 1 << 3,
    STOP = 1 << 4,
    DONE = 1 << 5,
};
static EventGroupHandle_t events;
static SemaphoreHandle_t tx;
static esp_websocket_client_handle_t active;
static marco_socket_callback_t receive;
static char socket_host[MARCO_SOCKET_HOST_CAPACITY];
static char socket_uri[MARCO_SOCKET_HOST_CAPACITY + sizeof("wss:///events") - 1];
static char auth[sizeof(AUTH_PREFIX) - 1 + TOKEN_CAPACITY];
static incoming_t incoming;

static void socket_event(void *arg, esp_event_base_t base, int32_t event_id, void *event)
{
    (void) arg;
    (void) base;
    const esp_websocket_event_data_t *e = event;
    switch (event_id) {
    case WEBSOCKET_EVENT_BEFORE_CONNECT:
        if (xEventGroupGetBits(events) & DIAL) {
            xEventGroupSetBits(events, DOWN);
        } else {
            xEventGroupSetBits(events, DIAL);
        }
        break;
#if WS_TRANSPORT_HEADER_CALLBACK_SUPPORT
    case WEBSOCKET_EVENT_HEADER_RECEIVED:
        if (e && e->data_ptr && e->data_len >= 9 && !strncasecmp(e->data_ptr, "Location:", 9)) {
            xEventGroupSetBits(events, DOWN);
        }
        break;
#endif
    case WEBSOCKET_EVENT_CONNECTED:
        xEventGroupSetBits(events, OPEN);
        break;
    case WEBSOCKET_EVENT_DATA:
        if (e && (xEventGroupGetBits(events) & (AUTH | DOWN | STOP)) == AUTH) {
            const char *msg = accept_text(&incoming, e->fin, e->op_code, e->payload_len,
                                          e->payload_offset, e->data_ptr, e->data_len);
            if (msg) {
                receive(msg);
            }
        }
        break;
    case WEBSOCKET_EVENT_ERROR:
    case WEBSOCKET_EVENT_DISCONNECTED:
    case WEBSOCKET_EVENT_CLOSED:
    case WEBSOCKET_EVENT_FINISH:
        xEventGroupSetBits(events, DOWN);
        break;
    default:
        break;
    }
}

static bool transmit(const char *data, int length)
{
    if (esp_websocket_client_send_text(active, data, length, pdMS_TO_TICKS(2000)) != length) {
        xEventGroupSetBits(events, DOWN);
        return false;
    }
    return true;
}

bool marco_socket_send(const char *msg)
{
    size_t n = msg ? strnlen(msg, MARCO_SOCKET_MESSAGE_MAX + 1) : 0;
    if (!n || n > MARCO_SOCKET_MESSAGE_MAX || !tx || !xSemaphoreTake(tx, pdMS_TO_TICKS(2000))) {
        return false;
    }
    bool ok = active && (xEventGroupGetBits(events) & (AUTH | DOWN | STOP)) == AUTH &&
              transmit(msg, (int) n);
    xSemaphoreGive(tx);
    return ok;
}

static bool authenticate(esp_websocket_client_handle_t ws)
{
    xSemaphoreTake(tx, portMAX_DELAY);
    const EventBits_t state = xEventGroupGetBits(events);
    bool ok = (state & (DIAL | OPEN | DOWN | STOP)) == (DIAL | OPEN);
    if (ok) {
        // Publish under the send lock so no other text can precede auth. Accept
        // a response even if it arrives before send_text returns to this task.
        active = ws;
        xEventGroupSetBits(events, AUTH);
        ok = transmit(auth, (int) strlen(auth));
    }
    xSemaphoreGive(tx);
    return ok;
}

static bool run_connection(void)
{
    const esp_websocket_client_config_t config = {
        .uri = socket_uri,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .cert_common_name = socket_host,
        .disable_auto_reconnect = true,
        .keep_alive_enable = true,
        .ping_interval_sec = 25,
        .pingpong_timeout_sec = 40,
        .network_timeout_ms = 8000,
        .task_stack = 6144,
        .buffer_size = MARCO_SOCKET_MESSAGE_MAX,
    };
    xEventGroupClearBits(events, DIAL | OPEN | DOWN | AUTH);
    incoming.used = incoming.total = 0;
    esp_websocket_client_handle_t ws = esp_websocket_client_init(&config);
    if (!ws) {
        return false;
    }
    bool stable = false;
    if (esp_websocket_register_events(ws, WEBSOCKET_EVENT_ANY, socket_event, NULL) == ESP_OK &&
        esp_websocket_client_start(ws) == ESP_OK) {
        // Wait for the client task to start before asking the library to destroy
        // it, including when a stop arrives concurrently with task creation.
        xEventGroupWaitBits(events, OPEN | DOWN, pdFALSE, pdFALSE, pdMS_TO_TICKS(15000));
        if (authenticate(ws)) {
            int64_t opened = esp_timer_get_time();
            while (
                wifi_manager_is_connected() &&
                !(xEventGroupWaitBits(events, DOWN | STOP, pdFALSE, pdFALSE, pdMS_TO_TICKS(1000)) &
                  (DOWN | STOP))) {
                // A failed login or rapid server close must not reset backoff.
                stable = esp_timer_get_time() - opened >= 60000000;
            }
        }
    }
    xEventGroupSetBits(events, DOWN);
    xSemaphoreTake(tx, portMAX_DELAY);
    active = NULL;
    xSemaphoreGive(tx);
    // destroy waits for the event task to exit before releasing the handle.
    esp_websocket_client_destroy(ws);
    return stable;
}

static void forget_token(void)
{
    volatile char *p = auth;
    for (size_t i = 0; i < sizeof(auth); i++) {
        p[i] = 0;
    }
}

static void socket_task(void *arg)
{
    (void) arg;
    unsigned delay = 1;
    while (!(xEventGroupGetBits(events) & STOP)) {
        if (!wifi_manager_is_connected()) {
            xEventGroupWaitBits(events, STOP, pdFALSE, pdFALSE, pdMS_TO_TICKS(1000));
            continue;
        }
        if (run_connection()) {
            delay = 1;
        }
        xEventGroupWaitBits(events, STOP, pdFALSE, pdFALSE, pdMS_TO_TICKS(delay * 1000));
        delay = retry_delay(delay);
    }
    forget_token();
    receive = NULL;
    xEventGroupSetBits(events, DONE);
    vTaskDelete(NULL);
}

bool marco_socket_start(const char *frame_url, const char *token, marco_socket_callback_t callback)
{
    static StaticEventGroup_t event_storage;
    static StaticSemaphore_t tx_storage;
    if (!valid_token(token) || !callback || (events && !(xEventGroupGetBits(events) & DONE)) ||
        !marco_socket_host_from_url(frame_url, socket_host)) {
        return false;
    }
    if (!events) {
        tx = xSemaphoreCreateMutexStatic(&tx_storage);
        events = xEventGroupCreateStatic(&event_storage);
    }
    snprintf(socket_uri, sizeof(socket_uri), "wss://%s/events", socket_host);
    xEventGroupClearBits(events, DIAL | OPEN | DOWN | AUTH | STOP | DONE);
    memcpy(auth, AUTH_PREFIX, sizeof(AUTH_PREFIX) - 1);
    strcpy(auth + sizeof(AUTH_PREFIX) - 1, token);
    receive = callback;
    if (xTaskCreate(socket_task, "marco_socket", 4096, NULL, 4, NULL) != pdPASS) {
        forget_token();
        receive = NULL;
        xEventGroupSetBits(events, DONE);
        return false;
    }
    return true;
}

void marco_socket_stop(void)
{
    if (events && !(xEventGroupGetBits(events) & DONE)) {
        xEventGroupSetBits(events, STOP);
        xEventGroupWaitBits(events, DONE, pdFALSE, pdTRUE, portMAX_DELAY);
    }
}
