// Local, volatile albums only. Run node marco/build.mjs before this suite.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "../webapp/node_modules/playwright/index.mjs";
import { createFixture } from "./fixture.mjs";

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

async function frame(t) {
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
  const errors = [],
    writes = [];
  t.after(async () => {
    await page.close();
    server.close();
    assert.deepEqual(errors, []);
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (req) => {
    if (req.method() !== "GET")
      writes.push([new URL(req.url()).pathname, req.postDataJSON()]);
  });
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
          (useWebKit ? "wk-" : "") + "remove-" + label + ".png",
        ),
      });
  };
  await page.goto("/");
  await el("#add:enabled").waitFor();
  const open = async (index = 0) => {
    await el(".tile").nth(index).tap();
    await el("canvas#large").waitFor();
    await el("#removePhoto").tap();
  };
  const photos = async (album) =>
    (await page.request.get("/api/images?album=" + album)).json();
  const confirm = async () => {
    await el("#confirmRemove").tap();
    await el("#sheet").waitFor({ state: "hidden" });
  };
  return { page, el, writes, open, confirm, photos, capture };
}

test("cancel or confirm one album copy, preserving identical names elsewhere", async (t) => {
  const { page, el, writes, photos, confirm, capture } = await frame(t);
  const family = await photos("Familia");
  const trip = await photos("Viajes");
  assert.equal(family[1].filename, trip[0].filename);
  await el(".tile").nth(1).tap();
  await el("canvas#large").waitFor();
  await capture("detail");
  await el("#removePhoto").tap();
  assert.match(await el("#removeMessage").innerText(), /«Familia»/);
  assert.ok(await el("canvas#large").isVisible());
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "cancelRemove",
  );
  await capture("confirm");
  await el("#cancelRemove").tap();
  assert.ok(await el("#display").isVisible());
  assert.deepEqual(writes, []);
  await el("#removePhoto").tap();
  await confirm();
  assert.deepEqual(writes, [
    ["/api/delete", { filepath: "Familia/" + family[1].filename }],
  ]);
  assert.deepEqual(await photos("Viajes"), trip);
  assert.deepEqual(
    await photos("Familia"),
    family.filter((_, i) => i !== 1),
  );
  assert.equal(await el(".tile").count(), 4);
  assert.ok(await el("#current").isVisible());
  assert.match(await el("#toast").innerText(), /Foto eliminada de «Familia»/);
  for (const key of ["filename", "thumbnail"])
    assert.equal(
      (
        await page.request.get("/api/image?filepath=Familia/" + family[1][key])
      ).status(),
      404,
    );
});

test("clears unlinked preview, leaves panel and rotation alone, handles empty album", async (t) => {
  const { page, el, writes, open, confirm, photos } = await frame(t);
  await open();
  await confirm();
  assert.equal((await page.request.get("/api/current_image")).status(), 404);
  assert.ok(await el("#current").isHidden());
  assert.equal(await el("#state").innerText(), "Marco conectado");
  await page.getByRole("button", { name: "Viajes" }).tap();
  await page.getByRole("button", { name: "Foto 1 de Viajes" }).waitFor();
  for (let i = 0; i < 2; i++) {
    await open();
    await confirm();
  }
  assert.deepEqual(await photos("Viajes"), []);
  assert.equal(await el("#tabs [aria-pressed=true]").innerText(), "Viajes");
  assert.match(await el("#grid").innerText(), /está vacío/);
  assert.deepEqual(
    writes.map(([path]) => path),
    Array(3).fill("/api/delete"),
  );
});

test("a stale selection cannot delete the next photo in its place", async (t) => {
  const { page, el, writes, open, confirm, photos } = await frame(t);
  const family = await photos("Familia");
  await open();
  assert.ok(
    (
      await page.request.post("/api/delete", {
        data: { filepath: "Familia/" + family[0].filename },
      })
    ).ok(),
  );
  await confirm();
  assert.deepEqual(writes, []);
  assert.match(await el("#toast").innerText(), /ya no está/);
  assert.deepEqual(await photos("Familia"), family.slice(1));
  assert.equal(await el(".tile").count(), 4);
});

test("refusal or false success never reports a deletion", async (t) => {
  const { page, el, writes, open, photos } = await frame(t);
  const family = await photos("Familia");
  await open();
  await page.route("**/api/delete", (route) => route.fulfill({ status: 503 }), {
    times: 1,
  });
  await el("#confirmRemove").tap();
  await el("#problem").waitFor();
  assert.match(await el("#problem").innerText(), /ocupado/);
  assert.ok(await el("#confirmRemove").isEnabled());
  await page.route(
    "**/api/delete",
    (route) => route.fulfill({ json: { status: "success" } }),
    { times: 1 },
  );
  await el("#confirmRemove").tap();
  await el("#problem").filter({ hasText: "sigue en el álbum" }).waitFor();
  assert.ok(await el("#confirmRemove").isDisabled());
  assert.ok(await el("#toast").isHidden());
  assert.deepEqual(await photos("Familia"), family);
  assert.equal(writes.length, 2);
});

test("failed readback after deletion asks for a refresh instead of a second delete", async (t) => {
  const { page, el, writes, open } = await frame(t);
  await open();
  let requests = 0;
  await page.route(/\/api\/images\?album=Familia$/, (route) =>
    ++requests === 2 ? route.abort() : route.continue(),
  );
  await el("#confirmRemove").tap();
  await el("#problem").waitFor();
  assert.match(await el("#problem").innerText(), /comprobar/);
  assert.ok(await el("#confirmRemove").isDisabled());
  assert.equal(await el("#cancelRemove").innerText(), "Cerrar");
  await el("#cancelRemove").tap();
  await page.getByRole("button", { name: "Familia", exact: true }).tap();
  await el(".tile").first().waitFor();
  assert.equal(await el(".tile").count(), 4);
  assert.equal(writes.length, 1);
});
