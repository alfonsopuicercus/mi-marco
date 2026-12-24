import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createFixture } from "./fixture.mjs";

async function setup(t, options) {
  const server = createFixture(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  return async (url, method = "GET", data, expected = 200) => {
    const body = data instanceof FormData ? data : JSON.stringify(data);
    const res = await fetch(base + url, { method, body, redirect: "error" });
    assert.equal(res.status, expected, method + " " + url);
    if (res.headers.get("content-type").startsWith("application/json")) return res.json();
    return Buffer.from(await res.arrayBuffer());
  };
}

test("EE04 demo gallery, display and rotation use the selected albums", async (t) => {
  const api = await setup(t);
  const info = await api("/api/system-info");
  assert.equal(info.board_name, "seeedstudio_xiao_ee04");
  assert.ok(info.storage_used > 0 && info.storage_used < info.storage_total);
  assert.match((await api("/original")).toString(), /PhotoFrame/);
  const family = await api("/api/images?album=Familia");
  assert.equal(family.length, 5);
  const thumbnail = (photo) => api("/api/image?filepath=" + photo.album + "/" + photo.thumbnail);
  assert.deepEqual(await api("/api/current_image"), await thumbnail(family[0]));
  await api("/api/display", "POST", { filepath: "Familia/" + family[3].filename });
  assert.deepEqual(await api("/api/current_image"), await thumbnail(family[3]));
  await api("/api/albums/enabled?name=Familia", "PUT", { enabled: false });
  await api("/api/albums/enabled?name=Viajes", "PUT", { enabled: true });
  await api("/api/rotate", "POST");
  const [trip] = await api("/api/images?album=Viajes");
  assert.deepEqual(await api("/api/current_image"), await thumbnail(trip));
});

test("schedule readback, unrelated patches, invalid changes and hotspot clock", async (t) => {
  const api = await setup(t, { hotspot: true });
  await api("/api/config", "POST", {
    rotate_schedules: [{ cron: ["0 8 *"], order: "sequential", source: "storage" }],
  });
  await api("/api/config", "PATCH", { auto_rotate: false });
  await api("/api/config", "PATCH", { rotate_cron: ["0 8 * * *"] }, 400);
  const rule = { id: "00000000", cron: ["0 9 *"] };
  await api("/api/config", "PATCH", { rotate_schedules: [rule, rule] }, 400);
  await api("/api/config", "PATCH", { rotate_schedules: [{ ...rule, id: "invalido" }] }, 400);
  await api("/api/keep_alive", "POST");
  const config = await api("/api/config");
  assert.equal(config.sd_rotation_mode, "sequential");
  assert.deepEqual(config.rotate_cron, ["0 8 *"]);
  assert.equal(config.auto_rotate, false);
  await api("/api/time", "POST", { timestamp: 1 }, 409);
  await api("/api/time", "POST", { timestamp: 1777124800 });
  assert.ok(Math.abs((await api("/api/time")).timestamp - 1777124800) < 5);
});

test("empty frame rejects bad uploads and only shows saved photo on request", async (t) => {
  const api = await setup(t, { empty: true });
  await api("/api/time", "POST", { timestamp: 1777124800 }, 409);
  await api("/api/current_image", "GET", undefined, 404);
  await api("/api/albums", "POST", { name: "../bad" }, 400);
  const name = "Días felices";
  const encoded = encodeURIComponent(name);
  await api("/api/albums", "POST", { name });
  assert.deepEqual((await api("/api/albums")).at(-1), { name, enabled: false });
  const jpg = readFileSync(new URL("../webapp/e2e/fixtures/thumb.jpg", import.meta.url));
  const gzip = gzipSync(Buffer.alloc(192000, 0x11));
  const upload = (data, thumbnail = jpg, expected = 400) => {
    const parts = new FormData();
    parts.append("image", new Blob([data], { type: "application/gzip" }), "frame.epdgz");
    if (thumbnail)
      parts.append("thumbnail", new Blob([thumbnail], { type: "image/jpeg" }), "frame.jpg");
    return api("/api/upload?album=" + encoded, "POST", parts, expected);
  };
  await upload(gzip, null);
  await upload(gzip, Buffer.from("not jpeg"));
  await upload(Buffer.from("not gzip"));
  await upload(gzipSync(Buffer.alloc(191999)));
  await upload(gzipSync(Buffer.alloc(192001)));
  assert.deepEqual(await api("/api/images?album=" + encoded), []);
  const before = (await api("/api/system-info")).storage_used;
  const result = await upload(gzip, jpg, 200);
  assert.equal(result.filepath, "/storage/images/" + name + "/frame.epdgz");
  assert.equal((await api("/api/system-info")).storage_used, before + gzip.length + jpg.length);
  assert.deepEqual(await api("/api/image?filepath=" + encoded + "/frame.epdgz"), gzip);
  await api("/api/current_image", "GET", undefined, 404);
  await api("/api/display", "POST", { filepath: name + "/frame.epdgz" });
  assert.deepEqual(await api("/api/current_image"), jpg);
});
