import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { chromium, webkit } from "../webapp/node_modules/playwright/index.mjs";
import {
  packEditable,
  unpackEditable,
} from "../webapp/src-es/utils/editSource.js";

const recipe = {
  album: "Árboles",
  transform: { rotation: 90, flipped: true },
  scaleMode: "custom",
  params: { contrast: 1.2, saturation: 0.6 },
};

// Synthetic marker stream to exercise segment boundaries independently of
// the browser JPEG encoder. The real browser decode check is below.
function markers(width, payload) {
  return new Blob(
    [
      Uint8Array.of(255, 216, 255, 224, 0, 7, 74, 70, 73, 70, 0), // SOI + APP0
      Uint8Array.of(255, 192, 0, 11, 8, 0, 240, width >> 8, width, 1, 1, 17, 0), // SOF0
      Uint8Array.of(255, 218, 0, 8, 1, 1, 0, 0, 63, 0), // SOS
      new Uint8Array(payload),
      Uint8Array.of(255, 217),
    ],
    { type: "image/jpeg" },
  );
}
const thumb = markers(400, 100);
const source = markers(900, 136000);

test("APP15 preserves APP0, a three-part master and the UTF-8 recipe", async () => {
  const packed = await packEditable(thumb, source, recipe);
  const bytes = new Uint8Array(await packed.arrayBuffer());
  assert.equal(packed.type, "image/jpeg");
  assert.deepEqual(
    bytes.slice(0, 11),
    new Uint8Array(await thumb.slice(0, 11).arrayBuffer()),
  );
  assert.deepEqual([...bytes.slice(11, 13)], [255, 239]);
  const { source: master, recipe: saved } = await unpackEditable(packed);
  assert.deepEqual(saved, recipe);
  assert.deepEqual(await master.arrayBuffer(), await source.arrayBuffer());
  const edited = await packEditable(thumb, master, recipe);
  assert.equal(edited.size, packed.size);
  await assert.rejects(packEditable(packed, master, recipe));
  await assert.rejects(packEditable(thumb, packed, recipe));
});

test("old, malformed, missing, oversized or nested sources cannot silently become masters", async () => {
  assert.equal(await unpackEditable(thumb), null);
  assert.equal(await unpackEditable(null), null);
  const packed = await packEditable(thumb, source, recipe);
  const bytes = new Uint8Array(await packed.arrayBuffer());
  const second = 11 + 12 + 60000;
  for (const [pos, value] of [
    [0, 0],
    [13, 255],
    [15, 0],
    [21, 255],
    [22, 0],
    [23, 255],
    [25, 0],
    [second + 10, 0],
    [second + 11, 2],
    [bytes.length - 1, 0],
  ]) {
    const bad = bytes.slice();
    bad[pos] = value;
    assert.equal(await unpackEditable(new Blob([bad])), null, "offset " + pos);
  }
  assert.equal(
    await unpackEditable(
      new Blob([bytes.slice(0, second), bytes.slice(second + 60012)]),
    ),
    null,
  );
  await assert.rejects(packEditable(thumb, markers(1001, 10), recipe));
  await assert.rejects(packEditable(thumb, markers(800, 151 * 1024), recipe));
  await assert.rejects(packEditable(thumb, source, { data: "x".repeat(8193) }));
  await assert.rejects(packEditable(thumb, source, []));
});

test("canvas photos keep a normal thumbnail and an independent compact uncropped JPEG", async (t) => {
  const browser =
    process.env.MARCO_WEBKIT === "1"
      ? await webkit.launch()
      : await chromium.launch({
          channel: existsSync(chromium.executablePath())
            ? "chromium"
            : "chrome",
        });
  t.after(() => browser.close());
  const page = await browser.newPage({
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const module = readFileSync(
    new URL("../webapp/src-es/utils/editSource.js", import.meta.url),
    "utf8",
  );
  const result = await page.evaluate(
    async ({ module, recipe }) => {
      const url = URL.createObjectURL(
        new Blob([module], { type: "text/javascript" }),
      );
      const { makeEditSource, packEditable, unpackEditable } = await import(
        url
      );
      URL.revokeObjectURL(url);
      const canvas = (w, h) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        return c;
      };
      async function read(blob) {
        const image = new Image();
        image.src = URL.createObjectURL(blob);
        try {
          await image.decode();
          const c = canvas(image.width, image.height);
          const ctx = c.getContext("2d");
          ctx.drawImage(image, 0, 0);
          const rgb = [...ctx.getImageData(10, 10, 1, 1).data];
          return { size: [image.width, image.height], rgb };
        } finally {
          URL.revokeObjectURL(image.src);
        }
      }
      const original = canvas(1200, 2000);
      const ctx = original.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, 1200, 2000);
      ctx.fillStyle = "red";
      ctx.fillRect(0, 640, 1200, 720);
      const crop = canvas(400, 240);
      crop
        .getContext("2d")
        .drawImage(original, 0, 640, 1200, 720, 0, 0, 400, 240);
      const thumb = await new Promise((r) =>
        crop.toBlob(r, "image/jpeg", 0.85),
      );
      const source = await makeEditSource(original);
      const editable = await packEditable(thumb, source, recipe);
      const saved = await unpackEditable(editable);
      // Highly textured images force the size cap and multi-segment path.
      const texture = canvas(1200, 1200);
      const context = texture.getContext("2d");
      const pixels = context.createImageData(1200, 1200);
      let s = 123;
      for (let i = 0; i < pixels.data.length; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        pixels.data[i] = i % 4 === 3 ? 255 : s >>> 24;
      }
      context.putImageData(pixels, 0, 0);
      const dense = await makeEditSource(texture);
      const multi = await packEditable(thumb, dense, recipe);
      const restored = await unpackEditable(multi);
      return {
        original: [original.width, original.height],
        plain: await read(thumb),
        full: await read(editable),
        master: await read(saved.source),
        multi: await read(multi),
        dense: await read(restored.source),
        bytes: dense.size,
        legacy: await unpackEditable(thumb),
        recipe: saved.recipe,
      };
    },
    { module, recipe },
  );
  assert.deepEqual(result.original, [1200, 2000]);
  assert.deepEqual(result.plain.size, [400, 240]);
  assert.ok(result.plain.rgb[0] > 240);
  assert.deepEqual(result.plain, result.full);
  assert.deepEqual(result.plain, result.multi);
  assert.deepEqual(result.master.size, [600, 1000]);
  assert.ok(result.master.rgb[2] > 240);
  assert.ok(result.dense.size[0] <= 1000);
  assert.ok(result.bytes > 60000 && result.bytes <= 150 * 1024);
  assert.deepEqual(result.recipe, recipe);
  assert.equal(result.legacy, null);
});
