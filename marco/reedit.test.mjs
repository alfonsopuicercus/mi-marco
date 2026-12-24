// Album edits use the built home page and editor, with an in-memory EE04.
// No request may leave the test server, including image fetches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { chromium, webkit } from "../webapp/node_modules/playwright/index.mjs";
import { createMockFrame } from "../webapp/e2e/mock-frame/server.mjs";
import { unpackEditable } from "../webapp/src-es/utils/editSource.js";

const local = (file) => fileURLToPath(new URL(file, import.meta.url));
const unpack = (image) =>
  unpackEditable(new Blob([image.thumbnail.data], { type: "image/jpeg" }));
const useWebKit = process.env.MARCO_WEBKIT === "1";

async function setup(t, keep) {
  const mock = createMockFrame({ profile: "ee04" });
  const origin = await mock.listen();
  t.after(() => mock.close());
  const state = mock.state;
  state.system.storage_total = 9306112;
  state.system.storage_used = 213000;
  state.battery.battery_connected = false;
  state.albums.Familia = { enabled: true, images: [] };
  const images = () => state.albums.Familia.images;
  const browser = useWebKit
    ? await webkit.launch()
    : await chromium.launch({
        channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome",
      });
  const page = await browser.newPage({
    locale: "es-ES",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(15000);
  const errors = [],
    writes = [],
    trace = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
    assert.equal(state.displayCount, 0);
    assert.equal(state.processingSaved, false);
    assert.ok(
      writes.every((path) => ["/api/upload", "/api/delete"].includes(path)),
      JSON.stringify(writes),
    );
  });
  await page.route("**/*", (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.pathname;
    if (url.origin !== origin) {
      errors.push("External request");
      return route.abort();
    }
    if (p === "/") return route.fulfill({ path: local("index.html") });
    if (p === "/original")
      return route.fulfill({ path: local("../main/webapp/index.html") });
    if (p.startsWith("/assets/") || p === "/icon.svg")
      return route.fulfill({ path: local("../main/webapp" + p) });
    if (p === "/measurement_sample.jpg")
      return route.fulfill({
        path: local("../main/resources/measurement_sample.jpg"),
      });
    if (p === "/apple-touch-icon.png")
      return route.fulfill({ path: local("apple-touch-icon.png") });
    if (req.method() !== "GET" && p !== "/api/keep_alive") {
      writes.push(p);
      trace.push(p);
    }
    if (p === "/api/image") trace.push(url.searchParams.get("filepath"));
    return route.continue();
  });
  await page.goto(origin + "/");
  const home = (selector) => page.locator(selector);
  await home("#add:enabled").waitFor();
  await home("#picker").setInputFiles(local("../.img/taipei101.jpg"));
  assert.equal(await home("#keepEditable").isChecked(), true);
  if (!keep) await home("#keepEditable").uncheck();
  await home("#now").uncheck();
  await home("#destination").selectOption("Familia");
  await home("#crop").selectOption("cover");
  await home("#offset").evaluate((slider) => {
    slider.value = 0;
    slider.dispatchEvent(new Event("change"));
  });
  await home("#savePhotos:enabled").click();
  await home("#sheet").waitFor({ state: "hidden" });
  await home("#grid .tile canvas").first().waitFor();
  assert.equal(images().length, 1);
  assert.deepEqual(writes, ["/api/upload"]);
  writes.length = trace.length = 0;
  const f = page.frameLocator("#studio iframe");
  const editor = (selector) => f.locator(selector);
  const active = async (group, name) =>
    editor(group + " .v-btn--active")
      .filter({ hasText: name })
      .first()
      .waitFor();
  const open = async (index = 0) => {
    await home("#grid .tile").nth(index).click();
    await home("#editSaved").click();
    await editor("#saveEdit").waitFor();
    await editor("canvas.processed").first().waitFor({ state: "attached" });
  };
  const presets = async () => {
    const summary = editor("summary").filter({ hasText: "Ajustar luz" });
    if (!(await summary.evaluate((el) => el.parentElement.open)))
      await summary.click();
  };
  const finish = async (count) => {
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().frame() === page.mainFrame() &&
          r.url().includes("/api/images?album=Familia") &&
          r.status() === 200,
      ),
      editor("#finishEdit").click(),
    ]);
    await home("#studio").waitFor({ state: "hidden" });
    await home("#grid .tile canvas")
      .nth(count - 1)
      .waitFor();
    assert.equal(await home("#grid .tile").count(), count);
    assert.equal(images().length, count);
  };
  return { images, editor, open, presets, finish, active, writes, trace };
}

test("edit a saved crop, cancel replacement, save a copy and reopen its framing and colors", async (t) => {
  const { images, editor, open, presets, finish, active, writes, trace } =
    await setup(t, true);
  const first = images()[0];
  const initial = await unpack(first);
  assert.equal(initial.recipe.scaleMode, "custom");
  assert.equal(initial.recipe.manual.y, 0);
  await open();
  await active(".framing-buttons", "Manual");
  await editor(".framing-buttons button").filter({ hasText: "Entera" }).click();
  await presets();
  await editor(".wrap-toggle button:visible")
    .filter({ hasText: "Vivo" })
    .click();
  await editor("#saveEdit").click();
  await editor("#cancelReplace").click();
  assert.deepEqual(writes, []);
  assert.equal(images().length, 1);
  await editor("#saveCopy").click();
  await finish(2);
  assert.deepEqual(writes, ["/api/upload"]);
  assert.equal(images()[0], first);
  const copy = images()[1],
    saved = await unpack(copy);
  assert.notDeepEqual(gunzipSync(copy.data), gunzipSync(first.data));
  assert.deepEqual(
    await saved.source.arrayBuffer(),
    await initial.source.arrayBuffer(),
  );
  assert.equal(saved.recipe.scaleMode, "fit");
  assert.notDeepEqual(saved.recipe.params, initial.recipe.params);
  await open(1);
  await active(".framing-buttons", "Entera");
  await presets();
  await active(".processing-controls:visible .wrap-toggle", "Vivo");
  await editor(".wrap-toggle button:visible")
    .filter({ hasText: "Blanco y negro" })
    .click();
  trace.length = 0;
  await editor("#saveEdit").click();
  await editor("#confirmEdit").click();
  await finish(2);
  assert.deepEqual(writes, ["/api/upload", "/api/upload", "/api/delete"]);
  assert.equal(images()[0], first);
  const changed = images()[1];
  assert.notEqual(changed.filename, copy.filename);
  assert.notDeepEqual(gunzipSync(changed.data), gunzipSync(copy.data));
  const result = await unpack(changed);
  assert.equal(result.recipe.params.saturation, 0);
  assert.deepEqual(
    await result.source.arrayBuffer(),
    await initial.source.arrayBuffer(),
  );
  const staged = trace.indexOf("/api/upload"),
    removed = trace.indexOf("/api/delete");
  for (const name of [
    changed.filename,
    changed.thumbnail.filename,
    copy.filename,
    copy.thumbnail.filename,
  ]) {
    const checked = trace.indexOf("Familia/" + name, staged + 1);
    assert.ok(
      checked > staged && checked < removed,
      "Before deleting, read back " + name,
    );
  }
});

test("older album photos open from the visible JPEG with a crop warning and save without picking a file again", async (t) => {
  const { images, editor, open, finish, writes } = await setup(t, false);
  const original = images()[0];
  assert.equal(await unpack(original), null);
  await open();
  await editor("#editInfo")
    .filter({ hasText: /recorte/i })
    .waitFor();
  await editor('[aria-label="Girar a la derecha"]').click();
  await editor("#saveCopy").click();
  await finish(2);
  assert.deepEqual(writes, ["/api/upload"]);
  assert.equal(images()[0], original);
  assert.notDeepEqual(gunzipSync(images()[1].data), gunzipSync(original.data));
});
