// Local EE04 and repository samples only. Build with node marco/build.mjs first.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { chromium, webkit } from "../webapp/node_modules/playwright/index.mjs";
import { createFixture } from "./fixture.mjs";
import { canvasDigest, expectedDigest } from "./proof-test.mjs";

const sample = readFileSync(
  new URL(
    "../process-cli/test/test-albums/Default/portrait.jpg",
    import.meta.url,
  ),
);
const useWebKit = process.env.MARCO_WEBKIT === "1";
let browser;
before(async () => {
  browser = useWebKit
    ? await webkit.launch()
    : await chromium.launch({
        channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome",
      });
});
after(async () => browser?.close());

async function batch(t, count) {
  const server = createFixture();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseURL = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
    locale: "es-ES",
  });
  const errors = [];
  t.after(async () => {
    await page.close();
    server.close();
    server.closeAllConnections();
    assert.deepEqual(errors, []);
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.abort(),
  );
  page.setDefaultTimeout(7500);
  const el = (selector) => page.locator(selector);
  const capture = async (label) => {
    assert.ok(
      await el("#sheet").evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
    );
    if (process.env.QA_DIR)
      await page.screenshot({
        path: join(
          process.env.QA_DIR,
          (useWebKit ? "wk-" : "") + "batch-" + label + ".png",
        ),
      });
  };
  await page.goto("/");
  await el("#add:enabled").waitFor();
  // Same input bytes make it obvious when the framing leaks to another file.
  await el("#picker").setInputFiles(
    Array.from({ length: count }, (_, n) => ({
      name: "foto" + n + ".jpg",
      buffer: sample,
      mimeType: "image/jpeg",
    })),
  );
  const ready = () => el("#applyAll:enabled").waitFor();
  const digest = async () => {
    await ready();
    return canvasDigest(el("#sample"));
  };
  const cover = async (offset) => {
    await el("#crop").selectOption("cover");
    await el("#offset").evaluate((slider, v) => {
      slider.value = v;
      slider.dispatchEvent(new Event("change"));
    }, offset);
    return digest();
  };
  const saved = () =>
    page.request.get("/api/images?album=Default").then((r) => r.json());
  const storedDigest = async (file) => {
    const path = encodeURIComponent("Default/" + file.filename);
    const r = await page.request.get("/api/image?filepath=" + path);
    return expectedDigest(gunzipSync(await r.body()));
  };
  const save = async () => {
    await el("#destination").selectOption("Default");
    await el("#savePhotos:enabled").click();
    await el("#sheet").waitFor({ state: "hidden", timeout: 30000 });
    assert.equal(await el("#tabs [aria-pressed=true]").innerText(), "General");
    return Promise.all((await saved()).map(storedDigest));
  };
  return { page, el, capture, digest, cover, save, saved };
}

test("ten photos keep independent framing, also when revisiting, and upload the ten approved proofs", async (t) => {
  const { page, el, capture, digest, cover, save, saved } = await batch(t, 10);
  const original = await digest();
  const top = await cover(0);
  assert.notEqual(top, original);
  assert.ok(await el("#prevPhoto").isDisabled());
  assert.ok(await el("#savePhotos").isHidden());
  await el("#upload").evaluate((form) => form.requestSubmit());
  assert.deepEqual(await saved(), []);
  await capture("first");
  await el("#nextPhoto").click();
  assert.equal(await digest(), original);
  assert.equal(await el("#crop").inputValue(), "fit");
  assert.equal(await el("#offset").inputValue(), "50");
  const bottom = await cover(100);
  assert.notEqual(bottom, top);
  await el("#applyAll").click();
  await capture("confirm");
  await el("#keepSeparate").click();
  await el("#prevPhoto").click();
  assert.equal(await digest(), top);
  assert.equal(await el("#offset").inputValue(), "0");
  await el("#nextPhoto").click();
  assert.equal(await digest(), bottom);
  assert.equal(await el("#offset").inputValue(), "100");
  for (let n = 3; n <= 10; n++) {
    assert.ok(await el("#savePhotos").isHidden());
    await el("#nextPhoto").click();
    assert.equal(await digest(), original);
    assert.equal(await el("#title").innerText(), "Foto " + n + " de 10");
  }
  assert.deepEqual(await saved(), []);
  await el("#now").check();
  await capture("last");
  assert.deepEqual(await save(), [top, bottom, ...Array(8).fill(original)]);
  assert.equal(
    expectedDigest(
      gunzipSync(await (await page.request.get("/api/current-epd")).body()),
    ),
    top,
  );
});

test("explicit apply uses the selected photo once, with later edits still independent", async (t) => {
  const { el, digest, cover, save, saved } = await batch(t, 4);
  const original = await digest();
  await el("#nextPhoto").click();
  const copied = await cover(70);
  assert.notEqual(copied, original);
  await el("#applyAll").click();
  assert.ok(await el("#savePhotos").isHidden());
  await el("#confirmApply").click();
  assert.deepEqual(await saved(), []);
  await el("#prevPhoto").click();
  assert.equal(await digest(), copied);
  assert.equal(await el("#offset").inputValue(), "70");
  await el("#crop").selectOption("fit");
  assert.equal(await digest(), original);
  assert.deepEqual(await save(), [original, copied, copied, copied]);
});

test("a failed transfer names the partial count and disables duplicate submission", async (t) => {
  const { page, el, saved } = await batch(t, 3);
  let uploaded = 0;
  await page.route("**/api/upload?*", (r) =>
    ++uploaded === 2 ? r.fulfill({ status: 507 }) : r.continue(),
  );
  await el("#applyAll").click();
  await el("#confirmApply").click();
  await el("#destination").selectOption("Default");
  await el("#savePhotos:enabled").click();
  await el("#problem").waitFor();
  assert.match(await el("#problem").innerText(), /General.*1/);
  assert.ok(await el("#savePhotos").isHidden());
  assert.equal((await saved()).length, 1);
  assert.equal(uploaded, 2);
});
