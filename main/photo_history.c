#include "photo_history.h"

#include <string.h>

static bool fits(const char *path)
{
    return path && path[0] && strlen(path) < PHOTO_HISTORY_PATH_MAX;
}

bool photo_history_empty(const photo_history_t *history)
{
    for (int i = 0; i < history->count; i++) {
        if (history->paths[i][0]) {
            return false;
        }
    }
    return true;
}

void photo_history_visit(photo_history_t *history, const char *path)
{
    if (history->cursor < history->count) {
        if (path && path[0] && strcmp(path, history->paths[history->cursor]) == 0) {
            return;  // restoring the same picture also preserves the forward branch
        }
        history->count = history->cursor + 1;
    }
    if (!fits(path)) {
        history->cursor = history->count;
        return;
    }
    if (history->count && strcmp(history->paths[history->count - 1], path) == 0) {
        // Returning to the last stored picture after a non-album draw.
        history->cursor = history->count - 1;
        return;
    }
    if (history->count == PHOTO_HISTORY_CAPACITY) {
        history->count--;
        memmove(history->paths, history->paths + 1, history->count * sizeof(history->paths[0]));
    }
    history->cursor = history->count++;
    memcpy(history->paths[history->cursor], path, strlen(path) + 1);
}

void photo_history_move(photo_history_t *history, const char *from, const char *to)
{
    if (!fits(from)) {
        return;
    }
    // Leave an empty slot for an unrepresentable destination. Even if that
    // slot is the cursor, both neighbors remain reachable in their direction.
    const char *replacement = fits(to) ? to : "";
    for (int i = 0; i < history->count; i++) {
        if (strcmp(history->paths[i], from) == 0) {
            memmove(history->paths[i], replacement, strlen(replacement) + 1);
        }
    }
}

bool photo_history_step(photo_history_t *history, int direction,
                        photo_step_result_t (*draw)(const char *, void *), void *ctx)
{
    if (!draw || (direction != -1 && direction != 1)) {
        return false;
    }
    const char *current = history->cursor < history->count ? history->paths[history->cursor] : "";
    for (int i = history->cursor + direction; i >= 0 && i < history->count; i += direction) {
        const char *candidate = history->paths[i];
        if (!candidate[0] || strcmp(candidate, current) == 0) {
            continue;
        }
        photo_step_result_t result = draw(candidate, ctx);
        if (result == PHOTO_SKIP) {
            continue;
        }
        if (result != PHOTO_SHOWN) {
            return false;
        }
        history->cursor = i;
        return true;
    }
    return false;
}
