#include "ota_policy.h"

#include <stdio.h>
#include <string.h>

#include "cJSON.h"
#include "config.h"
#include "esp_log.h"
#include "version.h"

static const char *TAG = "ota_manager";

static bool read_digest(const char *text, uint8_t out[32])
{
    const char *hex = "0123456789abcdef";
    if (!text || strlen(text) != 71 || strncmp(text, "sha256:", 7) != 0)
        return false;
    text += 7;
    for (int i = 0; i < 32; ++i) {
        const char *a = strchr(hex, text[2 * i]), *b = strchr(hex, text[2 * i + 1]);
        if (!a || !b)
            return false;
        out[i] = (uint8_t) (((a - hex) << 4) | (b - hex));
    }
    return true;
}

bool ota_release_parse(const char *json_text, const char *board_name, ota_release_t *release)
{
    cJSON *json = cJSON_Parse(json_text);
    if (!json)
        return false;
    bool ok = false;
    const char *tag = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(json, "tag_name"));
    cJSON *assets = cJSON_GetObjectItemCaseSensitive(json, "assets");
    if (!version_is_marco(tag) || !cJSON_IsArray(assets) ||
        cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(json, "draft")) ||
        cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(json, "prerelease")))
        goto done;

    char target[96];
    int n = snprintf(target, sizeof(target), "esp32-photoframe-%s.bin", board_name);
    if (n <= 0 || n >= (int) sizeof(target))
        goto done;
    n = snprintf(release->url, sizeof(release->url), MARCO_ASSET_ROOT "%s/%s", tag, target);
    if (n <= 0 || n >= (int) sizeof(release->url))
        goto done;
    cJSON *asset = NULL;
    cJSON_ArrayForEach(asset, assets)
    {
        const char *name = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(asset, "name"));
        if (!name || strcmp(name, target))
            continue;
        const char *url =
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(asset, "browser_download_url"));
        const char *digest =
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(asset, "digest"));
        cJSON *size = cJSON_GetObjectItemCaseSensitive(asset, "size");
        if (!url || strcmp(url, release->url) || !cJSON_IsNumber(size) ||
            size->valueint < OTA_UPLOAD_HEADER_LEN || size->valueint != size->valuedouble ||
            !read_digest(digest, release->digest))
            continue;
        release->size = (size_t) size->valueint;
        snprintf(release->version, sizeof(release->version), "%s", tag);
        ok = true;
        break;
    }
done:
    cJSON_Delete(json);
    return ok;
}

bool ota_release_matches(const ota_release_t *release, size_t size, const uint8_t digest[32],
                         const char *version, const char *image_board, const char *board)
{
    return size == release->size && !memcmp(release->digest, digest, 32) &&
           !strcmp(release->version, version) && image_board[0] && !strcmp(image_board, board);
}

bool ota_should_auto_install(bool automatic_check, const char *current, int cmp,
                             bool auto_update_enabled, const char *latest_version,
                             const char *rolled_back_version)
{
    // Only the daily (or boot) check installs; a user's "Check" offers Install instead
    bool auto_install = automatic_check && cmp < 0 && auto_update_enabled;
    if (auto_install && version_is_dev(current)) {
        // Every release counts as newer than a dev build, so this would replace a
        // test build at its first boot
        ESP_LOGI(TAG, "Not installing %s automatically over development build %s", latest_version,
                 current);
        auto_install = false;
    }
    if (auto_install && rolled_back_version[0] &&
        version_compare(latest_version, rolled_back_version) == 0) {
        ESP_LOGW(TAG, "Not installing %s automatically: this frame rolled back from it",
                 latest_version);
        auto_install = false;
    }
    return auto_install;
}

bool ota_battery_voltage_allows_auto_update(int mv)
{
    if (mv >= 0 && mv < OTA_AUTO_MIN_BATTERY_MV) {
        ESP_LOGW(TAG, "Battery at %d mV, below %d mV: not updating automatically", mv,
                 OTA_AUTO_MIN_BATTERY_MV);
        return false;
    }
    return true;
}

bool ota_rolled_back_is_stale(const char *current_version, const char *rolled_back_version)
{
    return version_compare(current_version, rolled_back_version) > 0;
}

ota_trial_action_t ota_trial_decide(const char *running_label, const char *current,
                                    const char *from, const char *from_version, const char *version,
                                    bool (*has_invalid_partition)(void), bool ran,
                                    bool reset_was_crash, uint8_t *crashes)
{
    // Back where the update started after the trial firmware ran (the bootloader's or
    // the software rollback), or with the partition the bootloader marked invalid; the
    // same firmware flashed by hand, or an install cut off before its switch, has
    // neither.
    if (strcmp(running_label, from) == 0 && strcmp(current, from_version) == 0 &&
        (ran || has_invalid_partition())) {
        return OTA_TRIAL_ROLLED_BACK;
    }
    if (strcmp(running_label, from) == 0 || version_compare(current, version) != 0) {
        // Flashed by hand since, which ends the trial
        return OTA_TRIAL_DROP;
    }

    if (reset_was_crash && *crashes < UINT8_MAX) {
        (*crashes)++;
    }
    return *crashes < OTA_TRIAL_MAX_CRASHES ? OTA_TRIAL_CONTINUE : OTA_TRIAL_ROLL_BACK;
}

// Polls a second at a time, spending *timeout_s; false if the check is still
// running when it runs out
static bool wait_for_check(const ota_check_ops_t *ops, int *timeout_s)
{
    while (*timeout_s > 0 && ops->checking(ops->ctx)) {
        ops->wait_1s(ops->ctx);
        (*timeout_s)--;
    }
    return !ops->checking(ops->ctx);
}

ota_check_result_t ota_check_and_wait(const ota_check_ops_t *ops, int timeout_s)
{
    // A second check can't start alongside a running one, and a request just after
    // the frame woke would otherwise fail outright
    if (ops->checking(ops->ctx)) {
        if (!wait_for_check(ops, &timeout_s)) {
            return OTA_CHECK_TIMED_OUT;
        }
        if (!ops->failed(ops->ctx)) {
            return OTA_CHECK_DONE;
        }
    }

    if (!ops->start(ops->ctx)) {
        return OTA_CHECK_NOT_STARTED;
    }
    return wait_for_check(ops, &timeout_s) ? OTA_CHECK_DONE : OTA_CHECK_TIMED_OUT;
}

// Offsets in an ESP-IDF app image: a 24-byte image header, an 8-byte segment
// header, then esp_app_desc_t (magic, secure version, reserved, version[32],
// project_name[32])
#define IMAGE_MAGIC 0xE9
#define APP_DESC_OFFSET 32
#define APP_DESC_MAGIC 0xABCD5432u
#define APP_DESC_VERSION_OFFSET (APP_DESC_OFFSET + 16)
#define APP_DESC_PROJECT_OFFSET (APP_DESC_OFFSET + 48)
#define APP_DESC_FIELD_LEN 32

static void copy_field(char *out, size_t out_len, const uint8_t *field)
{
    size_t n = strnlen((const char *) field, APP_DESC_FIELD_LEN);
    if (out_len == 0) {
        return;
    }
    if (n >= out_len) {
        n = out_len - 1;
    }
    memcpy(out, field, n);
    out[n] = '\0';
}

ota_upload_image_t ota_upload_check_header(const uint8_t *buf, size_t len, const char *project,
                                           char *version, size_t version_len)
{
    if (len < OTA_UPLOAD_HEADER_LEN || buf[0] != IMAGE_MAGIC) {
        return OTA_UPLOAD_IMAGE_NOT_APP;
    }
    const uint8_t *m = buf + APP_DESC_OFFSET;
    uint32_t magic = m[0] | (m[1] << 8) | (m[2] << 16) | ((uint32_t) m[3] << 24);
    if (magic != APP_DESC_MAGIC) {
        return OTA_UPLOAD_IMAGE_NOT_APP;
    }
    char name[APP_DESC_FIELD_LEN + 1];
    copy_field(name, sizeof(name), buf + APP_DESC_PROJECT_OFFSET);
    if (strcmp(name, project) != 0) {
        return OTA_UPLOAD_IMAGE_OTHER_PROJECT;
    }
    copy_field(version, version_len, buf + APP_DESC_VERSION_OFFSET);
    return OTA_UPLOAD_IMAGE_OK;
}

void ota_board_scan_init(ota_board_scan_t *scan)
{
    memset(scan, 0, sizeof(*scan));
}

void ota_board_scan_feed(ota_board_scan_t *scan, const uint8_t *data, size_t len)
{
    static const char marker[] = OTA_BOARD_MARKER;
    for (size_t i = 0; i < len && !scan->board[0]; i++) {
        char c = (char) data[i];
        if (scan->in_name) {
            if (c == '\0') {
                // An empty name is the marker constant itself, not a board's
                if (scan->name_len) {
                    memcpy(scan->board, scan->name, scan->name_len);
                    scan->board[scan->name_len] = '\0';
                }
                scan->in_name = false;
                scan->matched = 0;
            } else if (scan->name_len + 1 < sizeof(scan->name)) {
                scan->name[scan->name_len++] = c;
            } else {
                scan->in_name = false;  // too long to be a board name
                scan->matched = 0;
            }
            continue;
        }
        // The marker's first character appears nowhere else in it, so a
        // mismatch can restart from this byte
        scan->matched = (c == marker[scan->matched]) ? scan->matched + 1 : (c == marker[0]);
        if (scan->matched == sizeof(marker) - 1) {
            scan->in_name = true;
            scan->name_len = 0;
        }
    }
}

bool ota_upload_board_ok(const char *image_board, const char *board)
{
    return image_board[0] == '\0' || strcmp(image_board, board) == 0;
}
