// Build index.html first with node marco/build.mjs. Tests use an ephemeral
// loopback server and a new browser profile. QA_DIR enables PNG snapshots.
// Set MARCO_WEBKIT=1 to run the same suite using Playwright WebKit.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { chromium, webkit } from "../webapp/node_modules/playwright/index.mjs";
import { createFixture } from "./fixture.mjs";

const samples = ["../.img/taipei101.jpg", "../.img/sample.jpg"].map((name) =>
  fileURLToPath(new URL(name, import.meta.url)),
);
const useWebKit = process.env.MARCO_WEBKIT === "1";
const phone = useWebKit
  ? { width: 390, height: 844 }
  : { width: 430, height: 932 };
let browser;
before(async () => {
  assert.ok(
    existsSync(new URL("./index.html", import.meta.url)),
    "Run node marco/build.mjs first",
  );
  browser = useWebKit
    ? await webkit.launch({ headless: true })
    : await chromium.launch({
        headless: true,
        channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome",
      });
});
after(async () => browser?.close());

async function frame(t, { mobile, empty = false, offline = false }) {
  const server = createFixture({ empty, hotspot: empty });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const baseURL = "http://127.0.0.1:" + server.address().port;
  const context = await browser.newContext({
    baseURL,
    locale: "es-ES",
    timezoneId: "Europe/Madrid",
    viewport: mobile ? phone : { width: 1366, height: 900 },
    hasTouch: mobile,
    isMobile: mobile,
    serviceWorkers: "block",
  });
  const errors = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== baseURL) {
      errors.push("External request: " + url.origin);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  const el = (selector) => page.locator(selector);
  page.setDefaultTimeout(7500);
  page.on("pageerror", (err) => errors.push(err.message));
  const shot = async (label) => {
    if (process.env.QA_DIR)
      await page.screenshot({
        path: join(
          process.env.QA_DIR,
          (useWebKit ? "qa-webkit-" : "qa-") +
            (mobile ? "phone" : "desktop") +
            "-" +
            label +
            ".png",
        ),
        animations: "disabled",
        fullPage: true,
      });
  };
  t.after(async () => {
    try {
      if (!t.passed) {
        await shot("failure");
        t.diagnostic(await el("body").innerText({ timeout: 1000 }));
      }
    } finally {
      await context.close();
    }
    assert.deepEqual(errors, []);
  });
  const capture = async (label) => {
    await page.evaluate(() =>
      Promise.all(
        Array.from(document.images)
          .filter((el) => !el.hidden && el.src)
          .map((el) => el.decode()),
      ),
    );
    const width = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll("dialog[open]"),
      ].map((e) => e.scrollWidth - e.clientWidth),
    );
    assert.ok(
      width.every((d) => d <= 1),
      label + " horizontal overflow " + width,
    );
    await shot(label);
  };
  const get = async (endpoint) => {
    const response = await context.request.get("/api/" + endpoint);
    assert.ok(response.ok(), endpoint + " status " + response.status());
    return response.headers()["content-type"].startsWith("application/json")
      ? response.json()
      : response.body();
  };
  const clickDone = async (selector) => {
    await el(selector).click();
    await page.waitForFunction(
      () =>
        !document.querySelector("#sheet").open ||
        !document.querySelector("#problem").hidden,
    );
    assert.equal(
      await el("#problem").isVisible(),
      false,
      await el("#problem").innerText(),
    );
  };
  const select = async (name) => {
    await el("#tabs").getByRole("button", { name, exact: true }).click();
    await el("#grid .tile, #grid .empty strong").first().waitFor();
    assert.equal(await el("#tabs [aria-pressed=true]").innerText(), name);
  };
  if (offline)
    await page.route("**/api/system-info", (r) => r.abort(), { times: 1 });
  await page.goto("/");
  if (offline) {
    await el("#offline").waitFor();
    assert.ok(await el("#add").isDisabled());
    await capture("offline");
    await el("#retry").click();
  }
  await el("#add:enabled").waitFor();
  await el("#grid .tile, #grid .empty strong").first().waitFor();
  await capture(empty ? "empty" : "home");
  return { page, el, get, capture, clickDone, select };
}

for (const mobile of [true, false]) {
  const size = mobile ? "iPhone viewport " + phone.width : "desktop viewport";
  test(size + " · albums, next, display, pin and daily schedule", async (t) => {
    const { page, el, get, capture, clickDone, select } = await frame(t, {
      mobile,
    });
    assert.equal(await el("#tabs [aria-pressed=true]").innerText(), "Familia");
    assert.equal(await el("#grid .tile").count(), 5);
    const original = await get("current_image");
    await el("#next").click();
    await el("#wait").waitFor({ state: "hidden" });
    assert.notDeepEqual(await get("current_image"), original);
    await select("Viajes");
    assert.equal(await el("#grid .tile").count(), 2);
    const files = await get("images?album=Viajes");
    const thumb = (i) =>
      get(
        "image?filepath=" + encodeURIComponent("Viajes/" + files[i].thumbnail),
      );
    await el("#grid .tile").nth(1).click();
    await capture("choose");
    await clickDone("#display");
    assert.deepEqual(await get("current_image"), await thumb(1));
    assert.equal((await get("config")).auto_rotate, true);
    await el("#grid .tile").first().click();
    await clickDone("#pin");
    assert.deepEqual(await get("current_image"), await thumb(0));
    assert.equal((await get("config")).auto_rotate, false);
    assert.equal(await el("#when").innerText(), "Foto fija");
    await el("#gear").click();
    await el("#auto").check();
    await el("#at").fill("07:45");
    await el("#shuffle").uncheck();
    await el('#choices [value="Viajes"]').check();
    await capture("settings");
    await clickDone("#prefs .primary");
    const config = await get("config");
    assert.equal(config.auto_rotate, true);
    assert.deepEqual(config.rotate_cron, ["45 7 *"]);
    assert.equal(config.sd_rotation_mode, "sequential");
    assert.deepEqual(
      (await get("albums")).filter((a) => a.enabled).map((a) => a.name),
      ["Familia", "Viajes"],
    );
    await page.reload();
    await el("#add:enabled").waitFor();
    assert.match(await el("#when").innerText(), /07:45/);
    await el("#schedule").click();
    await el('a[href="/original"]').click();
    await page.waitForURL("**/original");
  });

  for (const empty of [false, true])
    test(
      size + " · " + (empty ? "first" : "additional") + " batch upload",
      async (t) => {
        const { el, get, capture, clickDone, select } = await frame(t, {
          mobile,
          empty,
        });
        const oldImage = empty ? null : await get("current_image");
        if (empty) assert.ok(await el("#current").isHidden());
        await el("#new").click();
        await el("#name").fill("Recuerdos");
        await capture(empty ? "new-first" : "new");
        await clickDone("#create .primary");
        assert.ok(
          (await get("albums")).find((a) => a.name === "Recuerdos")?.enabled,
        );
        assert.equal(
          await el("#tabs [aria-pressed=true]").innerText(),
          "Recuerdos",
        );
        await select(empty ? "General" : "Familia");
        await el("#picker").setInputFiles(samples);
        await el("#crop").selectOption(empty ? "fit" : "cover");
        await el("#nextPhoto:enabled").click();
        await el("#savePhotos:enabled").waitFor();
        assert.equal(await el("#crop").inputValue(), "fit");
        await el("#destination").selectOption("Recuerdos");
        assert.equal(await el("#now").isChecked(), empty);
        await capture(empty ? "upload" : "upload-cover");
        await clickDone("#savePhotos");
        const saved = await get("images?album=Recuerdos");
        assert.equal(saved.length, 2);
        assert.notEqual(saved[0].filename, saved[1].filename);
        for (const image of saved) {
          const packed = await get(
            "image?filepath=" +
              encodeURIComponent("Recuerdos/" + image.filename),
          );
          const panel = gunzipSync(packed);
          assert.equal(panel.length, 192000);
          const ink = new Set();
          for (const byte of panel) {
            ink.add(byte >> 4);
            ink.add(byte & 15);
          }
          assert.ok(
            ink.size > 2,
            "Image must contain more than two color codes",
          );
          assert.ok(
            [...ink].every((i) => [0, 1, 2, 3, 5, 6].includes(i)),
            "Invalid Spectra 6 ink index",
          );
        }
        const current = await get("current_image");
        if (empty) {
          const first = await get(
            "image?filepath=" +
              encodeURIComponent("Recuerdos/" + saved[0].thumbnail),
          );
          assert.deepEqual(current, first);
        } else assert.deepEqual(current, oldImage);
        await select("Recuerdos");
        assert.equal(await el("#grid .tile").count(), 2);
        await capture(empty ? "first-saved" : "added");
      },
    );
}

test("offline start recovers through the retry action", async (t) => {
  const { el } = await frame(t, { mobile: true, offline: true });
  assert.ok(await el("#offline").isHidden());
  assert.equal(await el("#grid .tile").count(), 5);
});

import { canvasDigest, expectedDigest } from "./proof-test.mjs";
import { unpackPanel, softenInk } from "../webapp/src-es/utils/panelPreview.js";

test("ink codes, high nibble first, no digital RGB or corrupt panel bytes", () => {
  const packed = Buffer.alloc(192000);
  packed.set([0x01, 0x23, 0x56]);
  const rgba = unpackPanel(packed);
  assert.deepEqual(
    [...rgba.slice(0, 24)],
    [
      48, 37, 46, 255, 178, 192, 192, 255, 216, 200, 82, 255, 142, 69, 58, 255,
      43, 80, 148, 255, 55, 80, 57, 255,
    ],
  );
  packed[191999] = 0x04;
  assert.throws(() => unpackPanel(packed), /Tinta/);
  assert.throws(() => unpackPanel(packed.slice(1)), /Tamaño/);
});

test("phone · exact panel data in import, current and stored photo; JPEG only for fallback", async (t) => {
  const { el, get, page, capture, clickDone } = await frame(t, {
    mobile: true,
    empty: true,
  });
  await el("#picker").setInputFiles(samples[0]);
  await el("#crop").selectOption("cover");
  await el("#savePhotos:enabled").waitFor();
  const before = await canvasDigest(el("#sample"));
  await clickDone("#savePhotos");
  const raw = gunzipSync(await get("current-epd"));
  const expected = expectedDigest(raw);
  assert.equal(before, expected);
  assert.equal(await canvasDigest(el("canvas#current")), expected);
  await el(".tile canvas").first().waitFor();
  await capture("ink");
  await el(".tile").first().click();
  assert.equal(await canvasDigest(el("canvas#large")), expected);
  await el(".close").click();
  await page.route("**/api/current-epd", (r) =>
    r.fulfill({ status: 200, body: "bad gzip" }),
  );
  await page.reload();
  await el("#add:enabled").waitFor();
  assert.equal(await el("#state").innerText(), "Miniatura");
  assert.ok(await el("img#current").isVisible());
});

test("phone · full interval list, from frame clock, reload, unchanged save, pause and daily", async (t) => {
  const { page, el, get, clickDone, capture } = await frame(t, {
    mobile: true,
  });
  for (const minutes of [2, 5, 10, 15, 30, 45, 60, 120, 300]) {
    await el("#gear").click();
    await el("#frequency").selectOption("interval");
    await el("#minutes").selectOption(String(minutes));
    assert.ok(await el("#at").isDisabled());
    if (minutes === 45) await capture("interval");
    const start = (await get("time")).timestamp;
    await clickDone("#prefs .primary");
    const cfg = await get("config");
    assert.equal(cfg.rotate_schedules[0].source, "storage");
    const [tag, period, anchor] = cfg.rotate_cron[0].split(" ");
    assert.equal(tag, "@every");
    assert.equal(+period, minutes);
    assert.ok(+anchor >= start && +anchor <= (await get("time")).timestamp);
    assert.equal(
      await el("#when").innerText(),
      "Cada " +
        (minutes < 60
          ? minutes + " minutos"
          : minutes === 60
            ? "1 hora"
            : minutes / 60 + " horas"),
    );
  }
  await page.reload();
  await el("#gear:enabled").click();
  assert.equal(await el("#frequency").inputValue(), "interval");
  assert.equal(await el("#minutes").inputValue(), "300");
  const rule = (await get("config")).rotate_cron;
  await page.route("**/api/time", (route) =>
    route.fulfill({ json: { timestamp: 1704067200 } }),
  );
  await el("#shuffle").uncheck();
  await clickDone("#prefs .primary");
  assert.deepEqual((await get("config")).rotate_cron, rule);
  await el("#gear").click();
  await el("#auto").uncheck();
  await clickDone("#prefs .primary");
  assert.equal(await el("#when").innerText(), "Foto fija");
  await el("#gear").click();
  await el("#auto").check();
  await clickDone("#prefs .primary");
  assert.deepEqual((await get("config")).rotate_cron, [
    "@every 300 1704067200",
  ]);
  await el("#gear").click();
  await el("#frequency").selectOption("day");
  await el("#at").fill("09:00");
  await clickDone("#prefs .primary");
  assert.deepEqual((await get("config")).rotate_cron, ["0 9 *"]);
});

test("preview reduces moire without tinting uniform areas or wrapping scan lines", () => {
  const black = [0, 0, 0, 255],
    white = [240, 240, 240, 255];
  const ramp = new Uint8ClampedArray([...black, ...white, ...black, ...white]);
  assert.deepEqual(
    [...softenInk(ramp, 2)],
    [40, 40, 40, 255, 200, 200, 200, 255, 40, 40, 40, 255, 200, 200, 200, 255],
  );
  const solid = new Uint8ClampedArray([...white, ...white, ...white, ...white]);
  const copy = solid.slice();
  assert.deepEqual(softenInk(solid, 2), copy);
});
