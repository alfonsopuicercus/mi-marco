#pragma once

#include <stdbool.h>

// hashes lists the first 16 lowercase SHA-256 hex digits of each cloud-enabled
// compressed panel file, in order, without separators. *index is the previous
// cloud position (-1 if unknown). Only a successful refresh changes *index.
bool marco_offline_show(const char *hashes, bool sequential, int *index);
