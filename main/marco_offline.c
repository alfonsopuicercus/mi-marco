#include "marco_offline.h"

#include <dirent.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "album_name.h"
#include "config.h"
#include "display_manager.h"
#include "esp_random.h"
#include "image_pick.h"
#include "psa/crypto.h"

#define PREFIX_LEN 16

// Keep the read buffer and gallery paths off the rotation task's stack. No
// cached filenames or hashes survive a move, replacement, or schedule change.
typedef struct {
    uint8_t bytes[4096];
    char album[256];
    char path[IMAGE_PICK_PATH_MAX];
    char chosen[IMAGE_PICK_PATH_MAX];
    int order[];
} scan_t;

static bool panel_prefix(scan_t *scan, char prefix[PREFIX_LEN])
{
    FILE *fp = fopen(scan->path, "rb");
    if (!fp) {
        return false;
    }
    psa_hash_operation_t op = PSA_HASH_OPERATION_INIT;
    uint8_t digest[32];
    size_t n, written = 0;
    bool ok = false;
    if (psa_hash_setup(&op, PSA_ALG_SHA_256) != PSA_SUCCESS) {
        goto done;
    }
    while ((n = fread(scan->bytes, 1, sizeof(scan->bytes), fp)) != 0) {
        if (psa_hash_update(&op, scan->bytes, n) != PSA_SUCCESS) {
            goto done;
        }
    }
    if (ferror(fp) || !feof(fp) ||
        psa_hash_finish(&op, digest, sizeof(digest), &written) != PSA_SUCCESS ||
        written != sizeof(digest)) {
        goto done;
    }
    static const char hex[] = "0123456789abcdef";
    for (size_t i = 0; i < PREFIX_LEN / 2; i++) {
        prefix[2 * i] = hex[digest[i] >> 4];
        prefix[2 * i + 1] = hex[digest[i] & 15];
    }
    ok = true;
done:
    psa_hash_abort(&op);
    fclose(fp);
    return ok;
}

// Rank by cloud position, independent of the order LittleFS returns files.
// Read each local file at most once and stop at the first priority match.
static size_t search_gallery(scan_t *scan, const char *hashes, size_t count)
{
    size_t best = count;
    DIR *root = opendir(IMAGE_DIRECTORY);
    if (!root) {
        return best;
    }
    struct dirent *album;
    while (best && (album = readdir(root)) != NULL) {
        if (album->d_type != DT_DIR || !album_name_is_valid(album->d_name)) {
            continue;
        }
        int len =
            snprintf(scan->album, sizeof(scan->album), "%s/%s", IMAGE_DIRECTORY, album->d_name);
        if (len < 0 || (size_t) len >= sizeof(scan->album)) {
            continue;
        }
        DIR *dir = opendir(scan->album);
        if (!dir) {
            continue;
        }
        struct dirent *file;
        while (best && (file = readdir(dir)) != NULL) {
            const char *name = file->d_name;
            const char *ext = strrchr(name, '.');
            if (file->d_type != DT_REG || name[0] == '.' || !ext || strcasecmp(ext, ".epdgz") ||
                strpbrk(name, "/\\") || strstr(name, "..")) {
                continue;
            }
            len = snprintf(scan->path, sizeof(scan->path), "%s/%s", scan->album, name);
            char prefix[PREFIX_LEN];
            if (len < 0 || (size_t) len >= sizeof(scan->path) || !panel_prefix(scan, prefix)) {
                continue;
            }
            for (size_t rank = 0; rank < best; rank++) {
                size_t offset = (size_t) scan->order[rank] * PREFIX_LEN;
                if (memcmp(hashes + offset, prefix, PREFIX_LEN) == 0) {
                    memcpy(scan->chosen, scan->path, (size_t) len + 1);
                    best = rank;
                    break;
                }
            }
        }
        closedir(dir);
    }
    closedir(root);
    return best;
}

bool marco_offline_show(const char *hashes, bool sequential, int *index)
{
    if (!index || !hashes || !*hashes) {
        return false;
    }
    size_t len = strlen(hashes);
    size_t count = len / PREFIX_LEN;
    if (len % PREFIX_LEN || count > INT_MAX || strspn(hashes, "0123456789abcdef") != len ||
        count > (SIZE_MAX - sizeof(scan_t)) / sizeof(int)) {
        return false;
    }
    scan_t *scan = malloc(sizeof(*scan) + count * sizeof(int));
    if (!scan) {
        return false;
    }
    // Starting just past the previous slot puts it last, as a fallback when
    // it is the only file available. Shuffle only the other slots.
    bool known = *index >= 0 && (size_t) *index < count;
    size_t start = known ? (size_t) *index + 1 : 0;
    for (size_t i = 0; i < count; i++) {
        scan->order[i] = (int) ((start + i) % count);
    }
    if (!sequential) {
        for (size_t n = count - (known ? 1 : 0); n > 1; n--) {
            size_t j = esp_random() % n;
            int tmp = scan->order[j];
            scan->order[j] = scan->order[n - 1];
            scan->order[n - 1] = tmp;
        }
    }
    size_t best = search_gallery(scan, hashes, count);
    bool shown = best < count && display_manager_show_image(scan->chosen) == ESP_OK;
    if (shown) {
        *index = scan->order[best];
    }
    free(scan);
    return shown;
}
