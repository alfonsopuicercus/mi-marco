#include "cron.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

// Advances *pp past the digits it parses.
static bool parse_uint(const char **pp, int *out)
{
    const char *p = *pp;
    if (!isdigit((unsigned char) *p)) {
        return false;
    }
    int v = 0;
    while (isdigit((unsigned char) *p)) {
        v = v * 10 + (*p - '0');
        if (v > 100000) {  // guard against overflow on absurd input
            return false;
        }
        p++;
    }
    *out = v;
    *pp = p;
    return true;
}

// Parses comma-separated terms into a bitmask over [lo, hi]; false on a
// malformed term or out-of-range value.
static bool parse_field(const char *field, int lo, int hi, bool is_dow, uint64_t *mask_out)
{
    uint64_t mask = 0;
    const char *p = field;

    if (*p == '\0') {
        return false;
    }

    while (1) {
        int start = lo;
        int end = hi;
        int step = 1;
        bool is_star = false;
        bool is_range = false;

        if (*p == '*') {
            p++;
            is_star = true;  // start/end already span the full range
        } else {
            if (!parse_uint(&p, &start)) {
                return false;
            }
            if (*p == '-') {
                p++;
                is_range = true;
                if (!parse_uint(&p, &end)) {
                    return false;
                }
            } else {
                end = start;  // single value (unless a step follows, handled below)
            }
        }

        if (*p == '/') {
            p++;
            if (!parse_uint(&p, &step) || step <= 0) {
                return false;
            }
            // A bare number followed by a step ("5/10") means "from 5 through hi".
            if (!is_star && !is_range) {
                end = hi;
            }
        }

        if (start < lo || end > hi || start > end) {
            return false;
        }

        for (int v = start; v <= end; v += step) {
            mask |= (1ULL << v);
        }

        if (*p == ',') {
            p++;
            continue;
        }
        break;
    }

    if (*p != '\0') {
        return false;  // trailing garbage
    }

    // Day-of-week 7 is Sunday, so "5-7" = Fri-Sun.
    if (is_dow && (mask & (1ULL << 7))) {
        mask = (mask | 1ULL) & 0x7F;
    }

    *mask_out = mask;
    return true;
}

static bool parse_interval(const char *minutes, const char *epoch, cron_rule_t *out)
{
    int period;
    if (!parse_uint(&minutes, &period) || *minutes != '\0') {
        return false;
    }
    const int choices[] = {2, 5, 10, 15, 30, 45, 60, 120, 300};
    bool supported = false;
    for (size_t i = 0; i < sizeof(choices) / sizeof(choices[0]); i++) {
        if (period == choices[i]) {
            supported = true;
            break;
        }
    }
    // A seconds timestamp, never a JS millisecond timestamp or a signed value.
    if (!supported || !*epoch || strlen(epoch) > 10) {
        return false;
    }
    int64_t anchor = 0;
    for (const char *p = epoch; *p; p++) {
        if (!isdigit((unsigned char) *p)) {
            return false;
        }
        anchor = 10 * anchor + (*p - '0');
    }
    if (!anchor || (time_t) anchor != anchor) {
        return false;
    }
    memset(out, 0, sizeof(*out));
    out->anchor = (time_t) anchor;
    out->interval_seconds = (uint16_t) (period * 60);
    return true;
}

bool cron_parse(const char *expr, cron_rule_t *out)
{
    if (!expr || !out) {
        return false;
    }

    char fields[3][32];
    int n = 0;
    const char *p = expr;

    while (*p && n < 3) {
        while (*p == ' ' || *p == '\t') {
            p++;
        }
        if (*p == '\0') {
            break;
        }
        int len = 0;
        while (*p && *p != ' ' && *p != '\t') {
            if (len >= (int) sizeof(fields[0]) - 1) {
                return false;  // field too long
            }
            fields[n][len++] = *p++;
        }
        fields[n][len] = '\0';
        n++;
    }
    while (*p == ' ' || *p == '\t') {
        p++;
    }
    if (n != 3 || *p != '\0') {
        return false;
    }

    if (strcmp(fields[0], "@every") == 0) {
        return parse_interval(fields[1], fields[2], out);
    }

    uint64_t minute_mask, hour_mask, dow_mask;
    if (!parse_field(fields[0], 0, 59, false, &minute_mask)) {
        return false;
    }
    if (!parse_field(fields[1], 0, 23, false, &hour_mask)) {
        return false;
    }
    if (!parse_field(fields[2], 0, 7, true, &dow_mask)) {
        return false;
    }

    memset(out, 0, sizeof(*out));
    out->minute = minute_mask;
    out->hour = (uint32_t) hour_mask;
    out->dow = (uint8_t) dow_mask;
    return true;
}

// A cold boot without WiFi or a battery-backed RTC can leave the clock at
// 1970. Use elapsed time since zero until the clock is set (same cutoff as
// periodic_tasks.c). The stored anchor stays intact and resumes after sync.
static time_t interval_anchor(const cron_rule_t *r, time_t now)
{
    const time_t clock_set = 1577836800;
    return now < clock_set && r->anchor >= clock_set ? 0 : r->anchor;
}

time_t cron_interval_latest(const cron_rule_t *r, time_t now)
{
    if (!r->interval_seconds) {
        return -1;
    }
    time_t anchor = interval_anchor(r, now);
    if (now < anchor + r->interval_seconds) {
        return -1;
    }
    return now - (now - anchor) % r->interval_seconds;
}

bool cron_match(const cron_rule_t *r, const struct tm *t)
{
    if (r->interval_seconds) {
        struct tm local = *t;
        time_t now = mktime(&local);
        return now != (time_t) -1 && cron_interval_latest(r, now) == now;
    }
    if (!(r->minute & (1ULL << t->tm_min))) {
        return false;
    }
    if (!(r->hour & (1UL << t->tm_hour))) {
        return false;
    }
    return (r->dow & (1UL << t->tm_wday)) != 0;
}

int cron_seconds_until_next(const struct tm *now, const cron_rule_t *rules, int n_rules)
{
    if (!now || !rules || n_rules <= 0) {
        return CRON_FALLBACK_SEC;
    }

    // Keep the caller's tm_isdst: in the repeated hour after a DST fall-back,
    // -1 lets each libc pick a different occurrence, an hour off. A caller that
    // doesn't know passes -1.
    struct tm base = *now;
    time_t t0 = mktime(&base);
    if (t0 == (time_t) -1) {
        return CRON_FALLBACK_SEC;
    }

    // Calculate elapsed slots directly in UTC. Only scan calendar minutes
    // earlier than the best such slot, no matter what second it falls on.
    time_t best = 0;
    bool calendar = false;
    for (int i = 0; i < n_rules; i++) {
        const cron_rule_t *r = &rules[i];
        if (!r->interval_seconds) {
            calendar = true;
            continue;
        }
        time_t last = cron_interval_latest(r, t0);
        time_t next = (last == -1 ? interval_anchor(r, t0) : last) + r->interval_seconds;
        if (!best || next < best) {
            best = next;
        }
    }
    time_t start = t0 - (t0 % 60) + 60;
    time_t limit = t0 + CRON_MAX_HORIZON_SEC;
    for (time_t t = start; calendar && t <= limit && (!best || t < best); t += 60) {
        struct tm cand;
        localtime_r(&t, &cand);

        for (int i = 0; i < n_rules; i++) {
            if (!rules[i].interval_seconds && cron_match(&rules[i], &cand)) {
                return (int) (t - t0);
            }
        }
    }

    return best && best <= limit ? (int) (best - t0) : CRON_FALLBACK_SEC;
}
