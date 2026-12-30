// Standalone test, no ESP-IDF or network. From the repository root:
// cc -std=gnu11 -Wall -Wextra -Werror host_tests/test_marco_socket.c -o /tmp/test_socket
// /tmp/test_socket
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define MARCO_SOCKET_HOST_TEST 1
#define WS_TRANSPORT_HEADER_CALLBACK_SUPPORT 1
#define pdTRUE 1
#define pdFALSE 0
#define pdPASS 1
#define ESP_OK 0
#define portMAX_DELAY UINT32_MAX
#define pdMS_TO_TICKS(n) (n)
typedef unsigned EventBits_t, StaticEventGroup_t, StaticSemaphore_t;
typedef unsigned *EventGroupHandle_t, *SemaphoreHandle_t;
typedef void *esp_websocket_client_handle_t;
typedef const char *esp_event_base_t;
typedef struct {
    const char *uri, *cert_common_name, *headers;
    int (*crt_bundle_attach)(void *);
    bool disable_auto_reconnect, keep_alive_enable, skip_cert_common_name_check;
    int ping_interval_sec, pingpong_timeout_sec, network_timeout_ms, task_stack, buffer_size;
} esp_websocket_client_config_t;
typedef struct {
    int data_len, op_code, payload_offset, payload_len;
    bool fin;
    const char *data_ptr;
} esp_websocket_event_data_t;
enum {
    WEBSOCKET_EVENT_ANY,
    WEBSOCKET_EVENT_BEFORE_CONNECT,
    WEBSOCKET_EVENT_HEADER_RECEIVED,
    WEBSOCKET_EVENT_CONNECTED,
    WEBSOCKET_EVENT_DATA,
    WEBSOCKET_EVENT_CLOSED,
    WEBSOCKET_EVENT_ERROR,
    WEBSOCKET_EVENT_FINISH,
    WEBSOCKET_EVENT_DISCONNECTED
};

#define SAMPLE_HOST "mi-marco.test-account-42.workers.dev"
#define SAMPLE_URL "https://" SAMPLE_HOST "/frame"
static bool creation_fails, short_write;
static int sends, received;
static char sent[1025], last[1025];
static void (*owner)(void *);
static void (*event_handler)(void *, esp_event_base_t, int32_t, void *);
static void (*dial)(void);
#define xSemaphoreCreateMutexStatic(s) (s)
#define xEventGroupCreateStatic(s) (s)
#define xSemaphoreTake(s, timeout) ((void) (timeout), assert(!*(s)), *(s) = 1)
#define xSemaphoreGive(s) (*(s) = 0)
#define xEventGroupGetBits(e) (*(e))
#define xEventGroupSetBits(e, b) (*(e) |= (b))
#define xEventGroupClearBits(e, b) (*(e) &= ~(b))
#define xEventGroupWaitBits(e, b, clear, all, timeout) (*(e) & (b))
#define xTaskCreate(fn, name, size, arg, prio, handle) (owner = (fn), !creation_fails)
#define vTaskDelete(task) ((void) 0)
#define wifi_manager_is_connected() false
#define esp_timer_get_time() 0
#define esp_websocket_register_events(ws, events, handler, ctx) (event_handler = (handler), ESP_OK)
#define esp_websocket_client_start(ws) (dial(), ESP_OK)
#define esp_websocket_client_destroy(ws) ((void) (ws))
static int esp_crt_bundle_attach(void *ignored)
{
    (void) ignored;
    return ESP_OK;
}

static esp_websocket_client_handle_t esp_websocket_client_init(
    const esp_websocket_client_config_t *c)
{
    assert(!strcmp(c->uri, "wss://" SAMPLE_HOST "/events"));
    assert(!strcmp(c->cert_common_name, SAMPLE_HOST));
    assert(c->crt_bundle_attach == esp_crt_bundle_attach && !c->skip_cert_common_name_check);
    assert(!c->headers && c->disable_auto_reconnect);
    assert(c->ping_interval_sec > 0 && c->pingpong_timeout_sec > 0 && c->keep_alive_enable);
    return &sends;
}
static int esp_websocket_client_send_text(void *ws, const char *msg, int len, int timeout)
{
    assert(ws && timeout > 0 && len > 0 && len <= 1024);
    memcpy(sent, msg, len);
    sent[len] = 0;
    ++sends;
    return short_write ? len - 1 : len;
}

#include "../main/marco_socket.c"

static void queue_copy(const char *msg)
{
    assert(strlen(msg) <= 1024);
    strcpy(last, msg);
    received++;
}

static void connected(void)
{
    event_handler(NULL, NULL, WEBSOCKET_EVENT_BEFORE_CONNECT, NULL);
    event_handler(NULL, NULL, WEBSOCKET_EVENT_CONNECTED, NULL);
}

static void redirect(void)
{
    event_handler(NULL, NULL, WEBSOCKET_EVENT_BEFORE_CONNECT, NULL);
    connected();
}

static void location(void)
{
    esp_websocket_event_data_t h = {.data_ptr = "lOcATion: https://example.invalid",
                                    .data_len = 33};
    event_handler(NULL, NULL, WEBSOCKET_EVENT_HEADER_RECEIVED, &h);
    connected();
}

static void chunk(int opcode, bool fin, const char *data, int total, int offset, int len)
{
    esp_websocket_event_data_t e = {.data_ptr = data,
                                    .data_len = len,
                                    .op_code = opcode,
                                    .fin = fin,
                                    .payload_len = total,
                                    .payload_offset = offset};
    event_handler(NULL, NULL, WEBSOCKET_EVENT_DATA, &e);
}

int main(void)
{
    // Only the canonical HTTPS image URL may designate the push origin.
    static const char *invalid[] = {
        NULL,
        "",
        "http://" SAMPLE_HOST "/frame",
        "https://" SAMPLE_HOST,
        "wss://" SAMPLE_HOST "/events",
        "https://evil@" SAMPLE_HOST "/frame",
        "https://" SAMPLE_HOST ":443/frame",
        "https://" SAMPLE_HOST "./frame",
        "https://" SAMPLE_HOST ".other.invalid/frame",
        "https://" SAMPLE_HOST "/Frame",
        "https://" SAMPLE_HOST "/frame/",
        SAMPLE_URL "?a=b",
        SAMPLE_URL "#fragment",
        "https://" SAMPLE_HOST "/sub/../frame",
        "https://other.demo.workers.dev/frame",
        "https://mi-marco..workers.dev/frame",
        "https://mi-marco.demo.foo.workers.dev/frame",
        "https://mi-marco.-bad.workers.dev/frame",
        "https://mi-marco.bad-.workers.dev/frame",
        "https://mi-marco.BAD.workers.dev/frame",
        "https://mi-marco.bad_name.workers.dev/frame",
        "https://mi-marco.a%2eb.workers.dev/frame",
        "https://mi-marco.a:b.workers.dev/frame",
        "https://mi-marco.foo@bar.workers.dev/frame",
        "https://mi-marco.bad/arg.workers.dev/frame",
        "https://mi-marco.foo\r\n.workers.dev/frame",
        "https://mi-marco.foo\\x.workers.dev/frame",
        "https://"
        "mi-marco.0123456789012345678901234567890123456789012345678901234567890123.workers.dev/"
        "frame",
    };
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); ++i) {
        assert(!marco_socket_host_from_url(invalid[i], NULL));
        assert(!marco_socket_start(invalid[i], "token", queue_copy));
    }
    char hostname[MARCO_SOCKET_HOST_CAPACITY];
    assert(marco_socket_host_from_url("https://mi-marco.x.workers.dev/frame", hostname));
    assert(!strcmp(hostname, "mi-marco.x.workers.dev"));
    assert(marco_socket_host_from_url(
        "https://"
        "mi-marco.012345678901234567890123456789012345678901234567890123456789012.workers.dev/"
        "frame",
        hostname));
    assert(strlen(hostname) == sizeof(hostname) - 1);

    char full[1026];
    memset(full, 'x', sizeof(full));
    full[1025] = 0;
    assert(!marco_socket_send("offline"));
    assert(!marco_socket_start(SAMPLE_URL, NULL, queue_copy));
    assert(!marco_socket_start(SAMPLE_URL, "", queue_copy));
    assert(!marco_socket_start(SAMPLE_URL, "bad\r\ntoken", queue_copy));
    assert(!marco_socket_start(SAMPLE_URL, full, queue_copy));
    assert(!marco_socket_start(SAMPLE_URL, "token", NULL));
    creation_fails = true;
    assert(!marco_socket_start(SAMPLE_URL, "token", queue_copy) && !auth[0]);
    creation_fails = false;
    char configured[] = SAMPLE_URL;
    assert(marco_socket_start(configured, "token", queue_copy));
    memset(configured, 0, sizeof(configured));  // socket task owns its connection details
    assert(!marco_socket_start("https://mi-marco.another.workers.dev/frame", "token", queue_copy));
    assert(!marco_socket_start(SAMPLE_URL, "other", queue_copy));
    assert(!marco_socket_send("before-open"));

    dial = location;
    run_connection();
    dial = redirect;
    run_connection();
    assert(sends == 0);
    dial = connected;
    run_connection();
    assert(sends == 1 && !strcmp(sent, "auth:token"));
    assert(!marco_socket_send("disconnected"));

    xEventGroupClearBits(events, DIAL | OPEN | DOWN | AUTH);
    connected();
    chunk(1, true, "early", 5, 0, 5);
    assert(!received && authenticate(&sends));
    assert(!marco_socket_send(full));
    assert(marco_socket_send("ack") && !strcmp(sent, "ack"));

    chunk(2, true, "bin", 3, 0, 3);
    chunk(1, false, "frag", 4, 0, 4);
    chunk(0, true, "ment", 4, 0, 4);
    chunk(1, true, "a\0b", 3, 0, 3);
    chunk(1, true, full, 1025, 0, 1025);
    chunk(1, true, "x", 4, 0, 1);
    chunk(1, true, "yz", 4, 2, 2);
    chunk(1, true, NULL, 4, -1, 4);
    assert(received == 0);
    chunk(1, true, "jo", 3, 0, 2);
    assert(received == 0);
    chunk(1, true, "b", 3, 2, 1);
    assert(received == 1 && !strcmp(last, "job"));
    chunk(1, true, full, 1024, 0, 1024);
    assert(received == 2 && strlen(last) == 1024);

    short_write = true;
    assert(!marco_socket_send("ack"));
    int count = sends;
    assert(!marco_socket_send("again") && sends == count);
    chunk(1, true, "late", 4, 0, 4);
    assert(received == 2);
    xEventGroupSetBits(events, STOP);
    owner(NULL);
    assert(!auth[0] && !receive && (xEventGroupGetBits(events) & DONE));
    assert(retry_delay(1) == 2 && retry_delay(16) == 32 && retry_delay(32) == 60 &&
           retry_delay(60) == 60);
    puts(
        "PASS: derived WSS origin, redirect rejection, auth ordering, text frames, send failure, "
        "backoff");
    return 0;
}
