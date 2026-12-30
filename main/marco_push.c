#include "marco_push.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "cron.h"
#include "marco_offline.h"
#include "marco_socket.h"
#include "rotation_source.h"
#ifndef MARCO_PUSH_HOST_TEST
#include "config_manager.h"
#include "display_manager.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "ota_manager.h"
#include "utils.h"
#include "wifi_manager.h"
#endif

#define HASH_LEN 64
#define LIST_MAX (48 * 16)
#define HEX "0123456789abcdef"

typedef struct {
    char text[MARCO_SOCKET_MESSAGE_MAX + 1];
} notice_t;

typedef struct {
    char tag[HASH_LEN + 1];
    char list[LIST_MAX + 1];
    bool pending;
    bool sequential;
    time_t due;
    cron_rule_t rule;
    int index;
} plan_t;

static QueueHandle_t inbox;
static _Atomic bool ready;
static _Atomic unsigned notices, requests, offline, next_due;
static notice_t latest;
static plan_t plan;
static schedule_t source;
static bool running;
static char token[SCHEDULE_TOKEN_MAX_LEN];
static char active_url[SCHEDULE_URL_MAX_LEN];
static time_t retry_at;
static unsigned failures;
static bool was_url;
static atomic_flag transfer = ATOMIC_FLAG_INIT;

bool marco_transfer_begin(void)
{
    return !atomic_flag_test_and_set(&transfer);
}

void marco_transfer_end(void)
{
    atomic_flag_clear(&transfer);
}

void marco_push_enable(void)
{
    inbox = xQueueCreate(1, sizeof(notice_t));
    ready = inbox != NULL;
}

void marco_push_status(cJSON *json)
{
    cJSON_AddNumberToObject(json, "push_events", notices);
    cJSON_AddNumberToObject(json, "push_fetches", requests);
    cJSON_AddNumberToObject(json, "push_offline", offline);
    cJSON_AddNumberToObject(json, "push_due", next_due);
}

static void receive(const char *text)
{
    static notice_t incoming;
    if (strlen(text) <= MARCO_SOCKET_MESSAGE_MAX) {
        strcpy(incoming.text, text);
        xQueueOverwrite(inbox, &incoming);
    }
}

static bool parse_plan(const char *text, plan_t *out)
{
    cJSON *root = cJSON_ParseWithOpts(text, NULL, true);
    if (!root)
        return false;
    const char *tag = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(root, "tag"));
    const char *list = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(root, "list"));
    const char *rule = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(root, "rule"));
    const cJSON *pending = cJSON_GetObjectItemCaseSensitive(root, "pending");
    const cJSON *seq = cJSON_GetObjectItemCaseSensitive(root, "seq");
    double due = cJSON_GetNumberValue(cJSON_GetObjectItemCaseSensitive(root, "at"));
    cron_rule_t compiled = {0};
    bool valid = tag && list && rule && cJSON_IsBool(seq) && cJSON_IsBool(pending) &&
                 (!*tag || (strlen(tag) == HASH_LEN && strspn(tag, HEX) == HASH_LEN)) &&
                 (!cJSON_IsTrue(pending) || *tag) && strlen(list) <= LIST_MAX &&
                 strlen(list) % 16 == 0 && strspn(list, HEX) == strlen(list) &&
                 ((due == 0 && !*rule && !*list) ||
                  (due >= 1577836800 && due <= 4294967295.0 && due == (time_t) due &&
                   strlen(rule) < 32 && cron_parse(rule, &compiled) &&
                   (compiled.interval_seconds
                        ? compiled.interval_seconds >= 120
                        : (compiled.minute && !(compiled.minute & (compiled.minute - 1)) &&
                           compiled.hour && !(compiled.hour & (compiled.hour - 1))))));
    if (valid) {
        out->sequential = cJSON_IsTrue(seq);
        out->pending = cJSON_IsTrue(pending);
        out->rule = compiled;
        out->due = (time_t) due;
        strcpy(out->tag, tag);
        strcpy(out->list, list);
        out->index = -1;
        for (size_t i = 0; list[i]; i += 16) {
            if (!strncmp(tag, list + i, 16)) {
                out->index = (int) (i / 16);
                break;
            }
        }
    }
    cJSON_Delete(root);
    return valid;
}

static bool matches(const char *etag)
{
    return plan.tag[0] && strlen(etag) == HASH_LEN + 2 && etag[0] == '"' &&
           etag[HASH_LEN + 1] == '"' && !memcmp(etag + 1, plan.tag, HASH_LEN);
}

static void acknowledge(const char *etag)
{
    if (strlen(etag) != HASH_LEN + 2 || etag[0] != '"' || etag[HASH_LEN + 1] != '"' ||
        strspn(etag + 1, HEX) != HASH_LEN)
        return;
    char msg[HASH_LEN + 5];
    snprintf(msg, sizeof(msg), "ack:%.64s", etag + 1);
    marco_socket_send(msg);
}

static void reset_source(void)
{
    if (running)
        marco_socket_stop();
    running = false;
    memset(token, 0, sizeof(token));
    memset(active_url, 0, sizeof(active_url));
    memset(&plan, 0, sizeof(plan));
    if (ready)
        xQueueReset(inbox);
    next_due = 0;
    retry_at = 0;
    failures = 0;
    was_url = false;
}

bool marco_push_tick(void)
{
    // Match only a configured Mi marco URL. Local storage, other servers, setup
    // mode and sleep keep the stock behavior. Clearing the device's URL
    // schedule detaches it without a new firmware installation.
    if (!config_manager_get_auto_rotate() || config_manager_get_deep_sleep_enabled() ||
        config_manager_get_schedule_count() != 1 || !config_manager_copy_schedule(0, &source) ||
        source.source != RULE_SOURCE_URL || !marco_socket_host_from_url(source.url, NULL) ||
        !source.access_token[0] || source.manage_config || source.save_downloaded ||
        source.header_key[0]) {
        if (running)
            reset_source();
        return false;
    }
    if (!ready)
        return true;
    if (running && (strcmp(active_url, source.url) || strcmp(token, source.access_token)))
        reset_source();
    if (!running) {
        if (!marco_socket_start(source.url, source.access_token, receive))
            return true;
        strcpy(active_url, source.url);
        strcpy(token, source.access_token);
        running = true;
    }
    time_t now = time(NULL);
    const char *etag = config_manager_get_image_etag(active_url);
    if (xQueueReceive(inbox, &latest, 0) == pdTRUE && parse_plan(latest.text, &plan)) {
        notices++;
        next_due = (unsigned) plan.due;
        retry_at = 0;
        failures = 0;
        if (matches(etag)) {
            acknowledge(etag);
            plan.pending = false;
        } else if (!plan.pending && !*etag && !was_url) {
            marco_socket_send("local");
        }
    }
    if (was_url && !*etag && !plan.pending)
        marco_socket_send("local");
    was_url = !!*etag;

    bool due = plan.due && now >= plan.due + 2;
    if ((!due && !plan.pending) || now < retry_at || display_manager_is_busy())
        return true;
    ota_status_t ota = {0};
    ota_get_status(&ota);
    if (ota.state == OTA_STATE_DOWNLOADING || ota.state == OTA_STATE_INSTALLING ||
        ota.state == OTA_STATE_SUCCESS)
        return true;
    if (!marco_transfer_begin())
        return true;
    // A KEY1 fetch may have displayed the queued selection meanwhile.
    if (!due && matches(config_manager_get_image_etag(active_url))) {
        acknowledge(config_manager_get_image_etag(active_url));
        plan.pending = false;
        marco_transfer_end();
        return true;
    }
    // Compute a local next slot before I/O, even if the network is down.
    // The server's next snapshot supersedes this estimate when available.
    if (due) {
        struct tm wall;
        localtime_r(&now, &wall);
        plan.due = now + cron_seconds_until_next(&wall, &plan.rule, 1);
        next_due = (unsigned) plan.due;
    }
    bool ok = false;
    if (wifi_manager_is_connected()) {
        requests++;
        ok = fetch_and_display_image_from_url(&source, ROTATION_TRIGGER_SCHEDULE, NULL) == ESP_OK;
    }
    if (ok) {
        etag = config_manager_get_image_etag(active_url);
        acknowledge(etag);
        was_url = !!*etag;
        plan.pending = false;
        failures = 0;
        retry_at = 0;
    } else if (plan.pending) {
        // Retry only an explicit, unacknowledged selection. The server
        // retains it and sends it again on a subsequent reconnect.
        if (++failures <= 3)
            retry_at = now + (5 << (failures - 1));
        else
            plan.pending = false;
    } else if (due && marco_offline_show(plan.list, plan.sequential, &plan.index)) {
        config_manager_clear_image_etag();
        was_url = false;
        offline++;
        marco_socket_send("local");
    }
    marco_transfer_end();
    return true;
}
