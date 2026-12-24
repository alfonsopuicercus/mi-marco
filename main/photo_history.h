#pragma once

#include <stdbool.h>
#include <stdint.h>

// Zero-initialize once. The entire history can live in RTC memory across
// deep sleep, without pointers, heap allocations or writes to flash.
#define PHOTO_HISTORY_CAPACITY 16
#define PHOTO_HISTORY_PATH_MAX 192

typedef struct {
    char paths[PHOTO_HISTORY_CAPACITY][PHOTO_HISTORY_PATH_MAX];
    uint8_t count;
    uint8_t cursor;  // index on the panel, or count for a non-album picture
} photo_history_t;

typedef enum {
    PHOTO_SHOWN,
    PHOTO_SKIP,  // unavailable image, keep looking
    PHOTO_STOP,  // busy or failed panel, leave the cursor alone
} photo_step_result_t;

bool photo_history_empty(const photo_history_t *history);

// Call only for a successful new draw outside photo_history_step. A NULL
// path or a path too long to store puts the panel beyond the last entry.
void photo_history_visit(photo_history_t *history, const char *path);
void photo_history_move(photo_history_t *history, const char *from, const char *to);

// Walk backward (-1) or forward (+1) without wrapping. The caller serializes
// access to the history and does not change it inside the draw callback.
bool photo_history_step(photo_history_t *history, int direction,
                        photo_step_result_t (*draw)(const char *, void *), void *ctx);
