// Standalone host test with deterministic clock, synthetic frames, no network.
// From the repository root, after configuring the host tests:
/*
   cc -std=gnu11 -Wall -Wextra -Werror -Wno-deprecated-declarations \
      -Ihost_tests/build/_deps/cjson-src host_tests/test_marco_push.c main/cron.c \
      host_tests/build/_deps/cjson-src/cJSON.c -lm -o host_tests/build/test_marco_push
   host_tests/build/test_marco_push
*/
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "../main/marco_offline.h"
#include "../main/marco_socket.h"
#include "../main/rotation_source.h"
#define MARCO_PUSH_HOST_TEST 1
#define ESP_OK 0
#define ESP_FAIL -1
typedef int esp_err_t;
static time_t clock_s = 1800000000;
static time_t fake_time(time_t *out)
{
    if (out)
        *out = clock_s;
    return clock_s;
}
#define time fake_time

static bool online = true;
static int dials, sent, closed, downloaded, offline_shows;
static char outgoing[MARCO_SOCKET_MESSAGE_MAX + 1];
static marco_socket_callback_t deliver;
static const char fake_token[] = "demo-frame-token";
static const char frame_url[] = "https://mi-marco.test-account-42.workers.dev/frame";
static const char alternative_url[] = "https://mi-marco.another-tenant.workers.dev/frame";
static const char *expected_url = frame_url;
static const char *expected_token = fake_token;

bool marco_socket_start(const char *url, const char *token, marco_socket_callback_t callback)
{
    assert(!deliver && callback && !strcmp(token, expected_token) && !strcmp(url, expected_url));
    dials++;
    deliver = callback;
    return true;
}
void marco_socket_stop(void)
{
    closed++;
    deliver = NULL;
}
bool marco_socket_send(const char *msg)
{
    if (!online || !deliver)
        return false;
    assert(msg && strlen(msg) <= MARCO_SOCKET_MESSAGE_MAX);
    strcpy(outgoing, msg);
    sent++;
    return true;
}
bool marco_offline_show(const char *hashes, bool sequential, int *index)
{
    assert(hashes && *hashes && index);
    (void) sequential;
    offline_shows++;
    *index = 0;
    return true;
}

#define ROTATION_TRIGGER_SCHEDULE 1
#define OTA_STATE_DOWNLOADING 1
#define OTA_STATE_INSTALLING 2
#define OTA_STATE_SUCCESS 3
typedef struct {
    int state;
} ota_status_t;
static int ota_state;
static void ota_get_status(ota_status_t *result)
{
    result->state = ota_state;
}

static bool automatic = true, sleeping, busy, fail_fetch;
static int schedule_count = 1;
static schedule_t fake_schedule;
static char image_etag[68];
#define TAG_A "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
#define TAG_B "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
#define ETAG_A "\"" TAG_A "\""
#define ETAG_B "\"" TAG_B "\""
static const char *selected = ETAG_A;
static bool config_manager_get_auto_rotate(void)
{
    return automatic;
}
static bool config_manager_get_deep_sleep_enabled(void)
{
    return sleeping;
}
static int config_manager_get_schedule_count(void)
{
    return schedule_count;
}
static bool config_manager_copy_schedule(int slot, schedule_t *dst)
{
    assert(slot == 0);
    *dst = fake_schedule;
    return true;
}
static const char *config_manager_get_image_etag(const char *url)
{
    assert(!strcmp(url, expected_url));
    return image_etag;
}
static void config_manager_clear_image_etag(void)
{
    image_etag[0] = 0;
}
static bool wifi_manager_is_connected(void)
{
    return online;
}
static bool display_manager_is_busy(void)
{
    return busy;
}
static esp_err_t fetch_and_display_image_from_url(const schedule_t *schedule, int trigger,
                                                  bool *unchanged)
{
    assert(online && !busy && !ota_state);
    assert(schedule->source == RULE_SOURCE_URL && !strcmp(schedule->url, expected_url));
    assert(!schedule->save_downloaded && !schedule->manage_config);
    assert(!strcmp(schedule->access_token, expected_token));
    assert(trigger == ROTATION_TRIGGER_SCHEDULE);
    downloaded++;
    if (fail_fetch)
        return ESP_FAIL;
    if (unchanged)
        *unchanged = !strcmp(selected, image_etag);
    strcpy(image_etag, selected);
    return ESP_OK;
}

// One-slot overwrite queue with the same copy semantics as the device.
#define pdTRUE 1
typedef struct {
    char slot[MARCO_SOCKET_MESSAGE_MAX + 1];
    bool occupied;
} fake_queue_t;
typedef fake_queue_t *QueueHandle_t;
static QueueHandle_t xQueueCreate(size_t count, size_t item_size)
{
    static fake_queue_t q;
    assert(count == 1 && item_size == sizeof(q.slot));
    return &q;
}
static void xQueueReset(QueueHandle_t q)
{
    q->occupied = false;
}
static void xQueueOverwrite(QueueHandle_t q, const void *input)
{
    memcpy(q->slot, input, sizeof(q->slot));
    q->occupied = true;
}
static int xQueueReceive(QueueHandle_t q, void *dest, int timeout)
{
    assert(!timeout);
    if (!q->occupied)
        return 0;
    memcpy(dest, q->slot, sizeof(q->slot));
    q->occupied = false;
    return pdTRUE;
}
#include "../main/marco_push.c"

#define IDLE "{\"tag\":\"\",\"pending\":false,\"at\":0,\"rule\":\"\",\"list\":\"\",\"seq\":false}"
#define PENDING(t) \
    "{\"tag\":\"" t "\",\"pending\":true,\"at\":0,\"rule\":\"\",\"list\":\"\",\"seq\":false}"

static void tick_seconds(int seconds)
{
    for (int i = 0; i < seconds; ++i) {
        ++clock_s;
        assert(marco_push_tick());
    }
}

static unsigned metric(const char *name)
{
    cJSON *status = cJSON_CreateObject();
    marco_push_status(status);
    const cJSON *entry = cJSON_GetObjectItemCaseSensitive(status, name);
    assert(cJSON_IsNumber(entry));
    unsigned val = (unsigned) cJSON_GetNumberValue(entry);
    cJSON_Delete(status);
    return val;
}

static void scheduled_plan(void)
{
    char message[MARCO_SOCKET_MESSAGE_MAX + 1];
    int written = snprintf(
        message, sizeof(message),
        "{\"tag\":\"" TAG_B
        "\",\"pending\":false,\"seq\":true,"
        "\"at\":%lld,\"rule\":\"@every 2 %lld\",\"list\":\"aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb\"}",
        (long long) clock_s + 120, (long long) clock_s);
    assert(written > 0 && written < (int) sizeof(message));
    deliver(message);
}
int main(void)
{
    setenv("TZ", "UTC0", 1);
    tzset();
    marco_push_enable();
    assert(!marco_push_tick());
    strcpy(fake_schedule.url, frame_url);
    strcpy(fake_schedule.access_token, fake_token);
    assert(!marco_push_tick());  // Local storage stays on its stock path.
    fake_schedule.source = RULE_SOURCE_URL;
    automatic = false;
    assert(!marco_push_tick());
    automatic = true;
    sleeping = true;
    assert(!marco_push_tick());
    sleeping = false;
    schedule_count = 2;
    assert(!marco_push_tick());
    schedule_count = 1;
    fake_schedule.save_downloaded = true;
    assert(!marco_push_tick());
    fake_schedule.save_downloaded = false;
    fake_schedule.manage_config = true;
    assert(!marco_push_tick());
    fake_schedule.manage_config = false;
    strcat(fake_schedule.url, ".invalid");
    assert(!marco_push_tick());
    strcpy(fake_schedule.url, frame_url);
    assert(dials == 0);
    tick_seconds(3600);
    assert(dials == 1 && downloaded == 0 && offline_shows == 0 && !sent);

    deliver("not JSON");
    tick_seconds(1);
    deliver(PENDING("bad"));
    tick_seconds(1);
    deliver(
        "{\"tag\":\"\",\"pending\":false,\"at\":1800000001,\"rule\":\"* * "
        "*\",\"list\":\"\",\"seq\":false}");
    tick_seconds(1);
    assert(metric("push_events") == 0 && metric("push_fetches") == 0);
    deliver(IDLE);
    tick_seconds(3600);
    assert(metric("push_events") == 1 && !downloaded && !offline_shows);
    assert(!strcmp(outgoing, "local"));

    // Latest command wins. A busy display and a firmware update defer it.
    deliver(PENDING(TAG_B));
    deliver(PENDING(TAG_A));
    busy = true;
    tick_seconds(15);
    busy = false;
    ota_state = OTA_STATE_DOWNLOADING;
    tick_seconds(15);
    assert(!downloaded);
    ota_state = 0;
    assert(marco_transfer_begin());
    assert(!marco_transfer_begin());
    tick_seconds(1);
    assert(!downloaded);
    marco_transfer_end();
    tick_seconds(1);
    assert(downloaded == 1 && !strcmp(outgoing, "ack:" TAG_A));
    assert(metric("push_events") == 2 && metric("push_fetches") == 1);
    deliver(PENDING(TAG_A));
    tick_seconds(3600);
    assert(downloaded == 1 && !strcmp(outgoing, "ack:" TAG_A));

    // A physical/local edit clears the ETag. Report once and leave it alone.
    int before = sent;
    config_manager_clear_image_etag();
    tick_seconds(7200);
    assert(sent == before + 1 && !strcmp(outgoing, "local") && downloaded == 1);

    // Reject invalid schedules while preserving the previous idle state.
    char too_long[MARCO_SOCKET_MESSAGE_MAX + 2];
    memset(too_long, 'x', sizeof(too_long) - 1);
    too_long[sizeof(too_long) - 1] = 0;
    deliver(too_long);
    tick_seconds(1);
    deliver(PENDING(TAG_B) "junk");
    tick_seconds(1);
    assert(metric("push_events") == 3 && downloaded == 1);

    // A replacement plan and a local keypress can arrive on the same tick.
    strcpy(image_etag, ETAG_A);
    tick_seconds(1);
    config_manager_clear_image_etag();
    before = sent;
    deliver(IDLE);
    tick_seconds(1);
    if (sent != before + 1) {
        fprintf(stderr, "Local override reported %d times in one tick, expected one.\n",
                sent - before);
        return 1;
    }
    assert(!strcmp(outgoing, "local") && downloaded == 1);

    // Explicit, unacknowledged commands retry at +5, +10 and +20 seconds only.
    fail_fetch = true;
    deliver(PENDING(TAG_B));
    tick_seconds(5);
    assert(downloaded == 2);
    tick_seconds(10);
    assert(downloaded == 3);
    tick_seconds(20);
    assert(downloaded == 4);
    tick_seconds(3600);
    assert(downloaded == 5 && offline_shows == 0);
    fail_fetch = false;
    selected = ETAG_B;
    deliver(PENDING(TAG_B));
    tick_seconds(1);
    assert(downloaded == 6 && !strcmp(outgoing, "ack:" TAG_B));

    // First slot uses the latest server time plus a two-second grace period.
    scheduled_plan();
    time_t due = clock_s + 120;
    tick_seconds(121);
    assert(metric("push_due") == due && downloaded == 6);
    selected = ETAG_A;
    tick_seconds(1);
    assert(downloaded == 7 && metric("push_due") == due + 120 && !strcmp(outgoing, "ack:" TAG_A));
    online = false;
    tick_seconds(119);
    assert(!offline_shows);
    tick_seconds(1);
    assert(downloaded == 7 && offline_shows == 1 && metric("push_offline") == 1 && !image_etag[0] &&
           metric("push_due") == due + 240);
    online = true;
    deliver(IDLE);
    tick_seconds(14400);
    assert(downloaded == 7 && !metric("push_due") && offline_shows == 1);

    // Disabling or changing the schedule detaches and drops queued work.
    deliver(PENDING(TAG_A));
    automatic = false;
    assert(!marco_push_tick() && closed == 1 && !deliver);
    automatic = true;
    tick_seconds(3600);
    assert(dials == 2 && downloaded == 7 && offline_shows == 1);
    // A changed origin or token must discard every queued command before dialing.
    deliver(PENDING(TAG_B));
    expected_url = alternative_url;
    strcpy(fake_schedule.url, expected_url);
    tick_seconds(2);
    assert(dials == 3 && closed == 2 && downloaded == 7 && !metric("push_due"));
    deliver(PENDING(TAG_A));
    expected_token = "new-demo-token";
    strcpy(fake_schedule.access_token, expected_token);
    tick_seconds(2);
    assert(dials == 4 && closed == 3 && downloaded == 7);
    deliver(PENDING(TAG_A));
    tick_seconds(1);
    assert(downloaded == 8 && !strcmp(outgoing, "ack:" TAG_A));
    strcat(fake_schedule.url, "?unexpected");
    assert(!marco_push_tick() && closed == 4 && !deliver);
    strcpy(fake_schedule.url, expected_url);
    tick_seconds(1);
    assert(dials == 5 && downloaded == 8);
    fake_schedule.access_token[0] = 0;
    assert(!marco_push_tick() && closed == 5 && !deliver);
    strcpy(fake_schedule.access_token, expected_token);
    tick_seconds(1);
    fake_schedule.source = RULE_SOURCE_STORAGE;
    assert(!marco_push_tick() && closed == 6 && !deliver);
    puts(
        "PASS: safe attachment, idle, validation, overwrite, busy/OTA deferral, ETag, local "
        "override, retry, due, offline, endpoint and token changes, detachment");
    return 0;
}
