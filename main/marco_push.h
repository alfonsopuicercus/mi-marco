#pragma once

#include <stdbool.h>

#include "cJSON.h"

void marco_push_enable(void);
// The active rotation task calls this once a second. True replaces the URL
// schedule for this tick, including while the connection is unavailable.
bool marco_push_tick(void);
void marco_push_status(cJSON *json);

// The KEY1, HTTP and schedule paths share the firmware's download file.
bool marco_transfer_begin(void);
void marco_transfer_end(void);
