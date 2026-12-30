import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultPalette,
  defaultProcessing,
} from "../webapp/e2e/mock-frame/state.mjs";
import { ELAPSED_MINUTES } from "../webapp/src/utils/cron.js";
import {
  defaults,
  nowInfo,
  nextDue,
  palette,
  patchConfig,
  processing,
} from "./settings.mjs";

const epoch = (s) => Date.parse(s + "Z") / 1000;
const madrid = "CET-1CEST,M3.5.0,M10.5.0/3";
const schedule = (rule, extra = {}) => ({
  auto_rotate: true,
  rotate_schedules: [
    { id: "", cron: [rule], source: "storage", order: "sequential", ...extra },
  ],
});

test("EE04 editor sees fresh panel presets, never network credentials", () => {
  const panel = palette();
  const process = processing();
  assert.deepEqual(panel, defaultPalette());
  assert.deepEqual(process, defaultProcessing());
  panel.red.r = -1;
  process.toneMode = "broken";
  assert.deepEqual(palette(), defaultPalette());
  assert.deepEqual(processing(), defaultProcessing());
  const c = defaults();
  assert.equal(c.wifi_mode, "sta");
  assert.equal(c.timezone, madrid);
  assert.equal(c.auto_rotate, false);
  assert.equal(c.sd_rotation_mode, "random");
  assert.equal(c.rotation_mode, "storage");
  assert.deepEqual(c.rotate_cron, ["0 9 *"]);
  assert.equal(nextDue(c, epoch("2026-01-15T07:59:00")), null);
  assert.doesNotMatch(
    JSON.stringify(c),
    /password|access_token|wifi_ssid|device_id|http_header/,
  );
});

test("quick schedule save and pin are immutable with consistent aliases", () => {
  const before = defaults();
  const payload = { ...schedule("5 7 *"), timezone: madrid };
  const saved = patchConfig(before, payload);
  payload.rotate_schedules[0].cron[0] = "4 9 *";
  assert.deepEqual(before, defaults());
  assert.equal(saved.auto_rotate, true);
  assert.deepEqual(saved.rotate_cron, ["5 7 *"]);
  assert.equal(saved.sd_rotation_mode, "sequential");
  assert.deepEqual(saved.rotate_schedules, [
    { id: "00000000", cron: ["5 7 *"], source: "storage", order: "sequential" },
  ]);
  assert.deepEqual(patchConfig(saved, { auto_rotate: false }), {
    ...saved,
    auto_rotate: false,
  });
  assert.equal(saved.auto_rotate, true);
});

test("reject non-schedule writes, unsafe objects, unsupported clocks and rules", () => {
  const config = defaults();
  for (const input of [
    null,
    {},
    [],
    "{}",
    { timezone: "UTC0" },
    { auto_rotate: 1 },
    { auto_rotate: true, http_password: "secret" },
    { wifi_ssid: "test" },
    { auto_update: true },
    { deep_sleep_enabled: true },
    JSON.parse('{"__proto__":{"auto_rotate":true}}'),
    { rotate_schedules: [] },
    { rotate_schedules: [null] },
    {
      rotate_schedules: [
        ...schedule("0 9 *").rotate_schedules,
        ...schedule("0 8 *").rotate_schedules,
      ],
    },
    schedule("0 9 *", { id: [] }),
    schedule("0 9 *", { id: "xyz" }),
    schedule("0 9 *", { order: "unsupported" }),
    schedule("0 9 *", { source: "url" }),
    schedule("0 9 *", { access_token: "secret" }),
    schedule("0 9 *", { url: "https://example.org" }),
    schedule("0 9 *", { cron: ["0 9 *", "1 9 *"] }),
    schedule([0]),
    ...[
      "* * *",
      "60 9 *",
      "0 24 *",
      "0 9 2",
      "@every 1 1735689600",
      "@every 45 0",
      "@every 45 10000000000",
      "0 9 *\n",
      "0 9 * trailing",
    ].map((r) => schedule(r)),
  ]) {
    assert.throws(() => patchConfig(config, input), { status: 400 });
  }
  assert.deepEqual(config, defaults());
});

test("elapsed schedules start one full period after save and retain their UTC phase", () => {
  const start = epoch("2026-03-29T00:44:12");
  for (const minutes of ELAPSED_MINUTES) {
    const period = minutes * 60;
    const c = patchConfig(
      defaults(),
      schedule("@every " + minutes + " " + start),
    );
    assert.equal(nextDue(c, start - 1), start + period);
    assert.equal(nextDue(c, start), start + period);
    assert.equal(nextDue(c, start + period - 1), start + period);
    assert.equal(nextDue(c, start + period), start + 2 * period);
    assert.equal(nextDue(c, start + 103 * period + 17), start + 104 * period);
  }
});

test("Madrid 09:00 is a wall-clock appointment across both DST boundaries", () => {
  const c = patchConfig(defaults(), { auto_rotate: true });
  for (const [now, due] of [
    ["2026-03-28T07:59:59", "2026-03-28T08:00:00"],
    ["2026-03-28T08:00:00", "2026-03-29T07:00:00"],
    ["2026-10-24T07:00:00", "2026-10-25T08:00:00"],
    ["2026-12-31T23:59:59", "2027-01-01T08:00:00"],
  ]) {
    assert.equal(nextDue(c, epoch(now)), epoch(due));
  }
});

test("like the device clock, skip nonexistent times and honor both repeated times", () => {
  const c = patchConfig(defaults(), schedule("30 2 *"));
  assert.equal(
    nextDue(c, epoch("2026-03-28T01:30:00")),
    epoch("2026-03-30T00:30:00"),
  );
  assert.equal(
    nextDue(c, epoch("2026-10-24T23:44:00")),
    epoch("2026-10-25T00:30:00"),
  );
  assert.equal(
    nextDue(c, epoch("2026-10-25T00:30:00")),
    epoch("2026-10-25T01:30:00"),
  );
  assert.equal(
    nextDue(c, epoch("2026-10-25T01:30:00")),
    epoch("2026-10-26T01:30:00"),
  );
});

test("api/time returns Madrid local time including midnight and Unix seconds", () => {
  for (const [utc, local] of [
    ["2026-04-04T22:00:09", "2026-04-05 00:00:09"],
    ["2026-12-31T23:00:59", "2027-01-01 00:00:59"],
  ]) {
    const timestamp = epoch(utc);
    assert.deepEqual(nowInfo(defaults(), timestamp), {
      timestamp,
      time: local,
      timezone: madrid,
    });
  }
});
