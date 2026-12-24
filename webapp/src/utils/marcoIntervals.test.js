import { afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import * as es from "../../src-es/utils/cron.js";
import * as en from "./cron.js";
import { fakeFetch } from "../test/fakeFetch.js";
import { useSettingsStore } from "../../src-es/stores/settings.js";

const epoch = 1798029017;
const interval = (minutes, start = epoch) => `@every ${minutes} ${start}`;
const schedule = (id, ...cron) => ({ id, cron, ...es.SCHEDULE_SETTINGS });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fixed elapsed intervals", () => {
  it.each([2, 5, 10, 15, 30, 45, 60, 120, 300])(
    "rotates after each full %i-minute interval",
    (minutes) => {
      const rule = interval(minutes);
      const card = es.cardFromCron(rule);
      expect(card).toMatchObject({ mode: "elapsed", elapsedMinutes: minutes, anchor: epoch });
      expect(es.compileCard(card)).toEqual([rule]);
      expect(es.describeCard(card)).toContain("intervalo fijo");
      expect(en.describeCard(en.cardFromCron(rule))).toContain("fixed interval");
      expect(en.isValidCron(rule)).toBe(true);
      expect(
        es.nextRuns([rule], new Date(epoch * 1000), 4).map((d) => d.getTime() / 1000 - epoch)
      ).toEqual([1, 2, 3, 4].map((n) => n * minutes * 60));
      expect(
        es.nextRuns([rule], new Date((epoch + minutes * 60) * 1000), 1)[0].getTime() / 1000
      ).toBe(epoch + minutes * 120);
    }
  );
  it.each([
    "@every 20 1",
    "@every 2 0",
    "@every 45 -123",
    "@every 2 1234567890123",
    "@every 5 1.5",
    "@every 5 12 3",
    "@every 45x 2",
    "@every 5\n12",
  ])("rejects %s", (text) => {
    expect(es.isValidCron(text)).toBe(false);
  });
  it("merges calendar and elapsed slots in real time, counting only simultaneous slots as conflicts", () => {
    const base = new Date(2026, 0, 1, 7, 30);
    const delayed = interval(30, base.getTime() / 1000 + 17);
    const aligned = interval(30, base.getTime() / 1000);
    const rules = ["invalid", "0 8 *", delayed, aligned];
    expect(
      es.nextRunsByRule(rules, base, 3).map(({ date, rule }) => [(date - base) / 1000, rule])
    ).toEqual([
      [1800, 1],
      [1817, 2],
      [3600, 3],
    ]);
    expect(es.sourceConflict(rules, ["a", "b", "c", "d"], base)?.rules).toEqual([1, 3]);
    expect(es.sourceConflict(["0 8 *", delayed], ["a", "b"], base)).toBeNull();
  });
  it("round-trips both single and mixed schedules in both languages", () => {
    const schedules = [
      schedule("ffffffff", interval(45)),
      schedule("00000000", "0 8 *", interval(300)),
    ];
    for (const locale of [es, en])
      expect(locale.schedulesFromCards(locale.cardsFromSchedules(schedules))).toEqual(schedules);
  });
  it("anchors on save only for a new or changed period, preserving previous anchors on order changes", async () => {
    setActivePinia(createPinia());
    const schedules = [
      schedule("12345678", interval(45)),
      schedule("abcdefab", interval(15)),
      schedule("abcdefac", interval(300), "0 12 *"),
    ];
    const fetch = fakeFetch({
      "GET /api/config": { rotate_schedules: schedules },
      "PATCH /api/config": { status: "success" },
    });
    vi.stubGlobal("fetch", fetch);
    const store = useSettingsStore();
    await store.loadDeviceSettings();
    const clock = vi.spyOn(Date, "now").mockReturnValue((epoch + 150) * 1000);
    store.deviceSettings.rotateSchedules[0].order = "sequential";
    store.deviceSettings.rotateSchedules[1].cron = [interval(120)];
    store.deviceSettings.rotateSchedules.push(schedule("1234abcd", interval(2)));
    expect((await store.saveDeviceSettings()).success).toBe(true);
    const expected = [
      [interval(45)],
      [interval(120, epoch + 150)],
      [interval(300), "0 12 *"],
      [interval(2, epoch + 150)],
    ];
    expect(fetch.to("PATCH /api/config")[0].body.rotate_schedules.map((s) => s.cron)).toEqual(
      expected
    );
    expect(store.deviceSettings.rotateSchedules.map((s) => s.cron)).toEqual(expected);
    clock.mockReturnValue((epoch + 500) * 1000);
    store.deviceSettings.rotateSchedules[1].order = "sequential";
    await store.saveDeviceSettings();
    expect(fetch.to("PATCH /api/config")[1].body.rotate_schedules.map((s) => s.cron)).toEqual(
      expected
    );
    await store.saveDeviceSettings();
    expect(fetch.to("PATCH /api/config")).toHaveLength(2);
  });
});
