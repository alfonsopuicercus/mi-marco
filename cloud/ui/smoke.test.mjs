// Run node cloud/ui/build.mjs before this test. All requests are intercepted,
// with no server, personal images, external credentials or network access.
import { test } from "node:test";
import { loginForm, protect } from "../access.mjs";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { gzipSync } from "node:zlib";
import {
  chromium,
  webkit,
} from "../../webapp/node_modules/playwright/index.mjs";
import {
  defaultPalette,
  defaultProcessing,
  defaultConfig,
} from "../../webapp/e2e/mock-frame/state.mjs";

const origin = "https://marco.invalid";
const file = (name) => readFile(new URL("../public/" + name, import.meta.url));
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const ink = gzipSync(Buffer.alloc(192000, 0x11));
const photo = {
  album: "Paisajes",
  filename: "demo.epdgz",
  thumbnail: "demo.jpg",
};

test("Cloud preserves the original Apple icon and excludes hardware-only UI", async () => {
  assert.deepEqual(
    await file("apple-touch-icon.png"),
    await readFile(
      new URL("../../marco/apple-touch-icon.png", import.meta.url),
    ),
  );
  const home = String(await file("index.html"));
  assert.match(home, /apple-mobile-web-app-title" content="Mi marco"/);
  assert.doesNotMatch(
    home,
    /Ya está en el marco|Foto fija en el marco|Interfaz original|Actualizar Mi marco|Todos los ajustes/,
  );
  const editor = String(await file("assets/index.js"));
  assert.doesNotMatch(
    editor,
    /Formatear almacenamiento|Suspender el marco|Actualizar Mi marco|Generar con IA|Interfaz original en inglés|\/api\/ota\/|\/api\/format-storage/,
  );
});

for (const engine of [chromium, webkit]) {
  test(
    engine.name() +
      " mobile · gallery, display acknowledgement, Spanish editor, colour and schedule controls",
    async () => {
      const browser = await engine.launch({
        executablePath:
          process.env[engine.name().toUpperCase() + "_EXECUTABLE_PATH"],
      });
      try {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          locale: "es-ES",
          serviceWorkers: "block",
        });
        const errors = [];
        const headers = Object.fromEntries(protect(new Response(null)).headers);
        const posts = [];
        let state = "idle";
        const config = defaultConfig();
        config.rotate_schedules[0].cron = ["0 9 *"];
        const albums = [
          { name: "Default", enabled: false },
          { name: "Paisajes", enabled: true },
          { name: "Retratos", enabled: false },
        ];
        const page = await context.newPage();
        page.setDefaultTimeout(7500);
        page.on("pageerror", (error) => errors.push(error.message));
        await context.route("**/*", async (route) => {
          const req = route.request();
          if (req.url().startsWith("blob:" + origin + "/"))
            return route.continue();
          const { pathname, searchParams, origin: site } = new URL(req.url());
          const key = req.method() + " " + pathname;
          const json = (body) => route.fulfill({ json: body });
          if (site === origin) {
            if (
              req.method() === "GET" &&
              ([
                "/",
                "/original",
                "/icon.svg",
                "/apple-touch-icon.png",
              ].includes(pathname) ||
                /^\/assets\/[\w.-]+\.(js|css)$/.test(pathname))
            ) {
              const path =
                pathname === "/"
                  ? "index.html"
                  : pathname === "/original"
                    ? "original.html"
                    : pathname.slice(1);
              return route.fulfill({
                body: await file(path),
                headers,
                contentType: types[extname(path)],
              });
            }
            switch (key) {
              case "POST /logout":
              case "POST /login":
                posts.push([pathname, (await req.allHeaders()).origin]);
                return route.fulfill({
                  body: await loginForm().text(),
                  headers,
                  contentType: "text/html; charset=utf-8",
                });
              case "GET /api/system-info":
                return json({
                  width: 800,
                  height: 480,
                  display_type: "spectra6",
                  storage_total: 10000000,
                  storage_used: 300000,
                  has_flash_storage: true,
                  cloud_state: state,
                });
              case "GET /api/config":
                return json(config);
              case "GET /api/albums":
                return json(albums);
              case "GET /api/images":
                return json(
                  searchParams.get("album") === "Paisajes" ? [photo] : [],
                );
              case "GET /api/settings/palette":
                return json(defaultPalette());
              case "GET /api/settings/processing":
                return json(defaultProcessing());
              case "GET /api/current-epd":
              case "GET /api/image":
                if (searchParams.get("filepath")?.endsWith(".jpg"))
                  return route.fulfill({
                    body: await readFile(
                      new URL(
                        "../../webapp/e2e/fixtures/photo.jpg",
                        import.meta.url,
                      ),
                    ),
                    contentType: "image/jpeg",
                  });
                return route.fulfill({
                  body: ink,
                  contentType: "application/octet-stream",
                });
              case "POST /api/display":
                assert.equal(req.postDataJSON().filepath, "Paisajes/demo.epdgz");
                state = "waiting";
                return json({ status: "success" });
              case "POST /api/config":
                Object.assign(config, req.postDataJSON());
                return json({ status: "success" });
            }
          }
          errors.push(key);
          return route.abort();
        });
        try {
          await page.goto(origin + "/");
          await page.locator("#add:enabled").waitFor();
          assert.equal(
            await page.locator("#state").innerText(),
            "Copia guardada",
          );
          assert.deepEqual(await page.locator("#tabs button").allInnerTexts(), [
            "Paisajes",
            "Retratos",
            "General",
          ]);
          assert.equal(
            await page.locator("#current").evaluate((e) => e.tagName),
            "CANVAS",
          );
          await page.locator("#grid .tile").first().click();
          await page.locator("#pin").click();
          await page
            .locator("#state")
            .filter({ hasText: "Pendiente de sincronizar" })
            .waitFor();
          assert.equal(config.auto_rotate, false);
          state = "downloaded";
          await page
            .locator("#state")
            .filter({ hasText: "Recibida por el marco" })
            .waitFor({ timeout: 11000 });
          await page.reload();
          await page.locator("#add:enabled").waitFor();
          assert.equal(
            await page.locator("#state").innerText(),
            "Recibida por el marco",
          );
          await page.locator("#gear").click();
          assert.equal(
            await page.locator('form[action="/logout"][method="post"]').count(),
            1,
          );
          await page.locator("#auto").check();
          await page.locator("#at").waitFor();
          await page.locator("#colors").click();
          const f = page.frameLocator("#studio iframe");
          await f.getByText("Procesamiento", { exact: true }).first().waitFor();
          await f.getByText("Paleta", { exact: true }).first().click();
          await f.getByText("Guardar paleta", { exact: true }).waitFor();
          await f
            .getByRole("button", { name: "Editar foto", exact: true })
            .first()
            .click();
          await f.getByText("Elegir foto", { exact: true }).first().waitFor();
          assert.equal(
            await f
              .locator("html")
              .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
            true,
          );
          await f.locator(".marco-back").click();
          await page.locator("#studio").waitFor({ state: "hidden" });
          await page.locator("#grid .tile").first().click();
          await page.locator("#editSaved").click();
          await f.locator("#saveEdit").waitFor();
          await f
            .locator("canvas.processed")
            .first()
            .waitFor({ state: "attached" });
          await f.locator(".marco-back").click();
          await page.locator("#studio").waitFor({ state: "hidden" });
          await page.locator("#gear:enabled").click();
          await page.getByRole("button", { name: "Cerrar sesión" }).click();
          await page.locator('input[name="code"]').fill("synthetic-value");
          await page.locator('form[action="/login"] button').click();
          assert.deepEqual(posts, [
            ["/logout", origin],
            ["/login", origin],
          ]);
          assert.deepEqual(errors, []);
        } catch (error) {
          if (errors.length) console.error(errors);
          throw error;
        }
      } finally {
        await browser.close();
      }
    },
  );
}
