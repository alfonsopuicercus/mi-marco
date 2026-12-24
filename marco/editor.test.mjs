import { unpackEditable } from "../webapp/src-es/utils/editSource.js";
function visibleJPEG(buffer) {
  const jpg = Buffer.from(buffer);
  let start = 2;
  if (jpg.readUInt16BE(start) === 0xffe0)
    start += 2 + jpg.readUInt16BE(start + 2);
  let end = start;
  while (jpg.readUInt16BE(end) === 0xffef) end += 2 + jpg.readUInt16BE(end + 2);
  return Buffer.concat([jpg.subarray(0, start), jpg.subarray(end)]);
}
import { canvasDigest, expectedDigest } from "./proof-test.mjs";
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { chromium, webkit } from "../webapp/node_modules/playwright/index.mjs";
import {
  parseMultipart,
  boundaryOf,
} from "../webapp/e2e/mock-frame/multipart.mjs";
import { createMockFrame } from "../webapp/e2e/mock-frame/server.mjs";
import { isSpanishPanel } from "../webapp/src-es/language.js";
import { describeCard, cardFromCron } from "../webapp/src-es/utils/cron.js";
const qa = process.env.QA_DIR;
const useWebkit = !!process.env.MARCO_WEBKIT;
test("Spanish links leave setup and English UI intact", () => {
  assert.ok(isSpanishPanel("/original", "?es=1&vista=editar"));
  assert.ok(!isSpanishPanel("/original", ""));
  assert.ok(!isSpanishPanel("/provision", "?es=1"));
  assert.equal(
    describeCard(cardFromCron("0 9 *")),
    "A las 09:00, todos los días",
  );
});
test("Edit and save photo with Spanish controls", async (t) => {
  const mock = createMockFrame({ profile: "ee04" }),
    origin = await mock.listen();
  mock.state.system.storage_total = 9306112;
  mock.state.system.storage_used = 213000;
  mock.state.battery.battery_connected = false;
  mock.state.albums.Familia = { enabled: true, images: [] };
  mock.state.albums.Viajes = { enabled: true, images: [] };
  const browser = useWebkit
    ? await webkit.launch()
    : await chromium.launch({
        channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome",
      });
  const page = await browser.newPage({
    locale: "es-ES",
    isMobile: true,
    hasTouch: true,
    viewport: { width: useWebkit ? 390 : 360, height: 844 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(7500);
  const errors = [],
    uploads = [],
    thumbs = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const shot = async (label) => {
    if (qa)
      await page.screenshot({
        path: qa + "/editor-" + (useWebkit ? "wk-" : "ch-") + label + ".png",
      });
  };
  const path = (file) => fileURLToPath(new URL(file, import.meta.url));
  await page.route("**/*", async (r) => {
    const req = r.request(),
      url = new URL(req.url()),
      p = url.pathname;
    if (url.origin !== origin) {
      errors.push("External URL " + url.origin);
      return r.abort();
    }
    if (p === "/") return r.fulfill({ path: path("index.html") });
    if (p === "/original")
      return r.fulfill({ path: path("../main/webapp/index.html") });
    if (p.startsWith("/assets/") || p === "/icon.svg")
      return r.fulfill({ path: path("../main/webapp" + p) });
    if (p === "/measurement_sample.jpg")
      return r.fulfill({
        path: path("../main/resources/measurement_sample.jpg"),
      });
    if (p === "/apple-touch-icon.png")
      return r.fulfill({ path: path("apple-touch-icon.png") });
    return r.continue();
  });
  // Assert the bytes the device receives, including WebKit's multipart blobs.
  mock.server.on("request", (req) => {
    if (!["/api/upload", "/api/display-image"].includes(req.url.split("?")[0]))
      return;
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const parts = parseMultipart(
        Buffer.concat(chunks),
        boundaryOf(req.headers["content-type"]),
      );
      thumbs.push(parts.find((x) => x.name === "thumbnail").data);
      uploads.push(gunzipSync(parts.find((x) => x.name === "image").data));
    });
  });
  const f = page.frameLocator("#studio iframe");
  async function goHome() {
    // Closing the editor refreshes the home page. Let WebKit complete those
    // fetches before navigating to the separate English page or reopening it.
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes("/api/images?album=") &&
          r.request().frame() === page.mainFrame() &&
          r.status() === 200,
      ),
      f.locator(".marco-back").click(),
    ]);
    await page.locator("#grid .tile,#grid .empty strong").first().waitFor();
    // Closing a WebKit page while one of the concurrent requests is in
    // flight reports an access-control error. Wait for every visible tile.
    await page.waitForFunction(() =>
      [...document.querySelectorAll("#grid .tile")].every(
        (tile) =>
          tile.getBoundingClientRect().top >= innerHeight ||
          tile.querySelector("canvas, img"),
      ),
    );
  }
  const button = (name) => f.getByRole("button", { name, exact: true });
  const okWidth = async () =>
    assert.ok(
      await f
        .locator("html")
        .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      "Document overflow",
    );
  try {
    await page.goto(origin + "/");
    await page.locator("#edit:enabled").waitFor();
    await shot("home");
    await page.locator("#edit").click();
    await f.locator(".marco-back").waitFor();
    await f.getByText("Elegir foto", { exact: true }).first().waitFor();
    await shot("open");
    await okWidth();
    await goHome();
    await page.locator("#tabs").getByText("Familia", { exact: true }).click();
    await page.locator("#grid .empty strong").waitFor();
    await page.locator("#picker").setInputFiles(path("../.img/taipei101.jpg"));
    await page.locator("#editFile").click();
    await f.locator("summary").filter({ hasText: "Ajustar luz" }).waitFor();
    await f.locator("canvas.processed").first().waitFor({ state: "attached" });
    await page.waitForTimeout(600);
    const left = () => canvasDigest(f.locator("canvas.preview-canvas").first());
    const reference = await left();
    await shot("preview");
    const proof = await canvasDigest(f.locator("canvas.processed").first());
    await okWidth();
    await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/api/display-image") && r.status() === 200,
      ),
      button("Mostrar ahora").click(),
    ]);
    assert.equal(uploads[0]?.length, 192000);
    assert.equal(
      proof,
      expectedDigest(uploads[0]),
      "Spanish proof and uploaded bytes must match",
    );
    await f.locator("summary").filter({ hasText: "Ajustar luz" }).click();
    await button("Vivo").click();
    await f.locator(".v-snackbar").waitFor({ state: "hidden" });
    await page.waitForTimeout(400);
    assert.equal(
      await left(),
      reference,
      "Changing a preset must leave the original intact",
    );
    const secondProof = await canvasDigest(
      f.locator("canvas.processed").first(),
    );
    await shot("controls");
    await okWidth();
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes("/api/upload?album=Familia") && r.status() === 200,
      ),
      button("Guardar en álbum").click(),
    ]);
    assert.equal(secondProof, expectedDigest(uploads[1]));
    assert.equal(uploads[1]?.length, 192000);
    assert.ok((await unpackEditable(new Blob([thumbs[1]]))).recipe);
    assert.deepEqual(
      visibleJPEG(thumbs[0]),
      visibleJPEG(thumbs[1]),
      "The clean JPEG retains the same crop and original colors",
    );
    assert.ok(
      !uploads[0].equals(uploads[1]),
      "Preset must change panel pixels",
    );
    assert.equal(mock.state.albums.Familia.images.length, 1);
    await f.locator(".marco-nav button").nth(1).click();
    await page.waitForTimeout(250);
    await f.locator(".v-snackbar").waitFor({ state: "hidden" });
    await f.locator('.gallery-preview img[src^="blob:"]').first().waitFor();
    await shot("albums");
    await okWidth();
    await f.locator(".marco-nav button").nth(2).click();
    await page.waitForTimeout(300);
    await shot("prefs");
    await okWidth();
    await f.getByRole("tab", { name: "Cambio de foto" }).click();
    await page.waitForTimeout(400);
    await shot("schedule");
    await okWidth();
    await goHome();
    await page.locator("#studio").waitFor({ state: "hidden" });
    await page.locator("#gear").click();
    await page.locator("#colors").click();
    await f.getByRole("tab", { name: "Procesamiento" }).waitFor();
    await page.waitForTimeout(300);
    await shot("color");
    await okWidth();
    assert.equal(
      await f
        .getByRole("tab", { name: "Procesamiento" })
        .getAttribute("aria-selected"),
      "true",
    );
    const quickUpload = async () => {
      await page.locator("#add:enabled").waitFor();
      await page
        .locator("#picker")
        .setInputFiles(path("../.img/taipei101.jpg"));
      await page.locator("#now").uncheck();
      await page.locator("#savePhotos:enabled").click();
      await page.locator("#sheet").waitFor({ state: "hidden" });
      return uploads.at(-1);
    };
    const initial = structuredClone(mock.state.processing);
    await button("Suave").click();
    await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/settings/processing") &&
          r.request().method() === "POST" &&
          r.status() === 200,
      ),
      button("Guardar ajustes").click(),
    ]);
    assert.equal(mock.state.processingSaved, true);
    await goHome();
    await page.locator("#grid .tile").first().waitFor();
    const soft = await quickUpload();
    assert.equal(uploads.length, 3);
    assert.equal(soft.length, 192000);
    mock.state.processing = initial;
    const standard = await quickUpload();
    assert.equal(uploads.length, 4);
    assert.ok(
      !standard.equals(soft),
      "Quick uploads must use the processing settings saved in Spanish.",
    );
    await page.locator("#manage").click();
    // Three items are visible here. Wait for the last preview, not just
    // whichever thumbnail happened to decode first, before removing the iframe.
    await f.locator('.gallery-preview img[src^="blob:"]').nth(2).waitFor();
    await f.locator(".marco-nav button").nth(1).waitFor();
    assert.equal(
      await f.locator(".marco-nav button").nth(1).getAttribute("aria-pressed"),
      "true",
    );
    await goHome();
    await page.locator("#gear:enabled").click();
    await page.locator("#settingsAll").click();
    await f.getByRole("tab", { name: "Paleta", exact: true }).click();
    await page.waitForTimeout(500);
    await shot("palette");
    await okWidth();
    await goHome();
    // A check never installs on its own. Exercise the real quick link and
    // both error and success responses with the mock EE04 only.
    mock.state.ota.current_version = "v2.26.0-marco.5";
    mock.state.ota.release = "v2.26.0-marco.6";
    mock.state.ota.checkFails = true;
    mock.state.config.auto_update = false;
    await page.locator("#gear:enabled").click();
    await page.locator("#updates").click();
    await button("Buscar").click();
    await f.getByText(/No se han podido buscar actualizaciones/).waitFor();
    assert.equal(await button("Instalar").count(), 0);
    mock.state.ota.checkFails = false;
    await button("Buscar").click();
    await button("Instalar").waitFor();
    await okWidth();
    await shot("update");
    assert.equal(mock.state.otaInstalls, 0);
    await button("Instalar").click();
    await f.getByText(/Actualización instalada/).waitFor();
    assert.equal(mock.state.otaInstalls, 1);
    assert.equal(mock.state.config.auto_update, false);
    await goHome();
    // Finish the final thumbnail fetch before navigating away in WebKit.
    await page.locator(".tile canvas").nth(2).waitFor();
    await page.goto(origin + "/original");
    await page.getByText("Upload Image", { exact: false }).first().waitFor();
    assert.deepEqual(errors, []);
  } catch (e) {
    await shot("failure");
    console.log("Page errors", errors);
    console.log(
      (
        await f
          .locator("body")
          .innerText({ timeout: 1100 })
          .catch(() => "No frame")
      ).slice(0, 1000),
    );
    throw e;
  } finally {
    await browser.close();
    await mock.close();
  }
});
