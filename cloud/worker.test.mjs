import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./worker.mjs";
const origin = "https://marco.invalid";
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const env = {
    SESSION_KEY: "s".repeat(48),
    SIGNIN_LIMIT: { limit: async () => ({ success: true }) },
    FAMILY_CODE: "x".repeat(26),
    FRAME_TOKEN: "t".repeat(42),
    ASSETS: { fetch: (r) => new Response(new URL(r.url).pathname) },
    DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        let params = [];
        return {
          bind(...p) {
            params = p;
            return this;
          },
          first() {
            return stmt.get(...params);
          },
          all() {
            return { results: stmt.all(...params) };
          },
          run() {
            return { meta: stmt.run(...params) };
          },
        };
      },
    },
  };
  let cookie = "";
  const call = (path, method = "GET", input, headers = {}) => {
    const json =
      input && !(input instanceof FormData || input instanceof URLSearchParams);
    return worker.fetch(
      new Request(origin + path, {
        method,
        headers: { Origin: origin, Cookie: cookie, ...headers },
        body: json ? JSON.stringify(input) : input,
      }),
      env,
    );
  };
  const login = async () => {
    const result = await call(
      "/login",
      "POST",
      new URLSearchParams({ code: env.FAMILY_CODE }),
    );
    assert.equal(result.status, 303);
    const c = result.headers.get("set-cookie");
    assert.match(c, /Secure; HttpOnly; SameSite=Lax/);
    cookie = c.split(";")[0];
  };
  const feed = (headers = {}) =>
    call("/frame", "GET", undefined, {
      Authorization: "Bearer " + env.FRAME_TOKEN,
      ...headers,
    });
  return { call, login, feed, env, db };
}
function photo(id, pixels = 192000) {
  const form = new FormData();
  const epd = gzipSync(Buffer.alloc(pixels, id));
  const jpg = Buffer.from([
    255,
    216,
    255,
    239,
    0,
    9,
    77,
    65,
    82,
    67,
    79,
    1,
    id,
    255,
    217,
  ]);
  form.append("image", new Blob([epd]), id + ".epdgz");
  form.append("thumbnail", new Blob([jpg]), id + ".jpg");
  return { form, epd, jpg };
}
test("login is closed by default, device and browser have distinct permissions", async () => {
  const { call, login, feed, env } = setup();
  assert.equal((await call("/")).status, 200);
  for (const path of [
    "/original",
    "/index.html",
    "/api/albums",
    "/api/current-epd",
    "/frame",
    "/assets/index.js",
  ])
    assert.equal((await call(path)).status, 401);
  assert.equal(
    (await call("/login", "POST", new URLSearchParams({ code: "no" }))).status,
    401,
  );
  assert.equal(
    (
      await call("/api/images", "GET", undefined, {
        Authorization: "Bearer " + env.FRAME_TOKEN,
      })
    ).status,
    401,
  );
  assert.equal((await feed()).status, 304);
  await login();
  assert.equal((await call("/frame")).status, 401);
  assert.equal(await (await call("/original?es=1")).text(), "/original.html");
  assert.equal(
    (
      await call(
        "/api/config",
        "POST",
        { auto_rotate: true },
        { Origin: "https://other.invalid" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await call("/api/config", "POST", { wifi_ssid: "new" })).status,
    400,
  );
  assert.equal((await call("/api/factory-reset", "POST", {})).status, 404);
  assert.equal(
    (await call("/api/albums", "POST", { name: "../xxx" })).status,
    400,
  );
  env.FAMILY_CODE = "y".repeat(26);
  assert.equal((await call("/api/images")).status, 401);
  delete env.FRAME_TOKEN;
  assert.equal((await call("/")).status, 503);
});
test("atomic pair storage, byte-exact conditional downloads, local override, album management", async () => {
  const { call, login, feed } = setup();
  await login();
  const p = photo(1),
    path = "Default/1.epdgz";
  assert.equal(
    (await call("/api/upload", "POST", photo(3, 10).form)).status,
    400,
  );
  assert.equal((await call("/api/upload", "POST", p.form)).status, 200);
  assert.equal((await call("/api/upload", "POST", p.form)).status, 409);
  const get = async (path) =>
    Buffer.from(await (await call(path)).arrayBuffer());
  assert.deepEqual(await get("/api/image?filepath=Default/1.jpg"), p.jpg);
  assert.equal(
    (await call("/api/display", "POST", { filepath: path })).status,
    200,
  );
  const status = async () =>
    (await (await call("/api/system-info")).json()).cloud_state;
  assert.equal(await status(), "waiting");
  const r = await feed();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Encoding"), null);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), p.epd);
  assert.equal(await status(), "waiting");
  assert.equal(
    (await feed({ "If-None-Match": r.headers.get("ETag") })).status,
    304,
  );
  assert.equal(await status(), "downloaded");
  assert.equal((await feed()).status, 304);
  assert.equal(await status(), "idle");
  assert.equal(
    (await call("/api/albums", "POST", { name: "Viajes" })).status,
    200,
  );
  assert.equal(
    (await call("/api/move", "POST", { filepath: path, album: "Viajes" }))
      .status,
    200,
  );
  assert.deepEqual(await get("/api/image?filepath=Viajes/1.epdgz"), p.epd);
  assert.equal(
    (await call("/api/delete", "POST", { filepath: "Viajes/1.epdgz" })).status,
    200,
  );
  assert.equal((await call("/api/albums?name=Viajes", "DELETE")).status, 200);
  assert.deepEqual(await get("/api/current-epd"), p.epd);
  assert.equal((await call("/api/albums?name=Default", "DELETE")).status, 400);
});
test("scheduled and button choices, paused selection, editor preview", async () => {
  const { call, login, feed, db } = setup();
  await login();
  for (const n of [1, 2])
    assert.equal(
      (await call("/api/upload", "POST", photo(n).form)).status,
      200,
    );
  assert.equal(
    (
      await call("/api/config", "POST", {
        auto_rotate: true,
        rotate_schedules: [
          { source: "storage", order: "sequential", cron: ["0 9 *"] },
        ],
      })
    ).status,
    200,
  );
  db.exec("UPDATE frame SET due=100");
  const val = async (opts) =>
    Buffer.from(await (await feed(opts)).arrayBuffer());
  assert.deepEqual(await val(), photo(1).epd);
  assert.deepEqual(
    await val({ "X-Rotation-Trigger": "rotate_button" }),
    photo(2).epd,
  );
  assert.equal(
    (await call("/api/config", "POST", { auto_rotate: false })).status,
    200,
  );
  assert.equal(db.prepare("SELECT due FROM frame").get().due, null);
  assert.equal(
    (await call("/api/display-image", "POST", photo(3).form)).status,
    200,
  );
  assert.deepEqual(await val(), photo(3).epd);
});

test("short login uses a separate signing key, and throttling precedes password checks", async () => {
  const { env, login, call } = setup();
  env.FAMILY_CODE = "abc1234";
  await login();
  assert.equal((await call("/api/config")).status, 200);
  env.SESSION_KEY = "k".repeat(45);
  assert.equal((await call("/api/config")).status, 401);
  env.SIGNIN_LIMIT.limit = async () => ({ success: false });
  const limited = await call(
    "/login",
    "POST",
    new URLSearchParams({ code: env.FAMILY_CODE }),
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  assert(!(await limited.text()).includes(env.FAMILY_CODE));
});

test("Madrid 09:00 and 5-minute timers advance once on polling and hold while paused", async (t) => {
  const { call, login, feed } = setup();
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-30T07:59:30Z"),
  });
  await login();
  for (const n of [1, 2, 3])
    assert.equal(
      (await call("/api/upload", "POST", photo(n).form)).status,
      200,
    );
  const post = async (path, data) =>
    assert.equal((await call("/api/" + path, "POST", data)).status, 200);
  const schedule = (rule) =>
    post("config", {
      auto_rotate: true,
      rotate_schedules: [
        {
          id: "00000000",
          cron: [rule],
          source: "storage",
          order: "sequential",
        },
      ],
    });
  const picture = async (n, etag = null) => {
    const response = await feed(etag ? { "If-None-Match": etag } : {});
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo(n).epd);
    return response.headers.get("etag");
  };
  const unchanged = async (etag) =>
    assert.equal((await feed({ "If-None-Match": etag })).status, 304);
  await post("display", { filepath: "Default/1.epdgz" });
  const first = await picture(1);
  await schedule("0 9 *");
  await unchanged(first);
  t.mock.timers.tick(30000);
  const second = await picture(2, first);
  await unchanged(second);
  await schedule("@every 5 " + Math.floor(Date.now() / 1000));
  t.mock.timers.tick(299000);
  await unchanged(second);
  t.mock.timers.tick(1000);
  const third = await picture(3, second);
  await unchanged(third);
  t.mock.timers.tick(1800000);
  const one = await picture(1, third);
  await unchanged(one);
  await post("config", { auto_rotate: false });
  t.mock.timers.tick(86400000);
  await unchanged(one);
});

test("Only a device can initiate the socket and the hub sees no origin secrets", async () => {
  const { env, call } = setup();
  const forwards = [];
  env.HUB = {
    idFromName: () => 1,
    get: () => ({
      fetch: (url, opts) => {
        forwards.push([url, opts]);
        return new Response(null, { status: 204 });
      },
    }),
  };
  assert.equal((await call("/events")).status, 426);
  assert.equal(
    (await call("/events", "GET", undefined, { Upgrade: "websocket" })).status,
    403,
  );
  const response = await worker.fetch(
    new Request(origin + "/events", {
      headers: {
        Authorization: "Bearer example",
        Cookie: "untrusted",
        "X-Marco-Snapshot": "bad",
        Upgrade: "websocket",
      },
    }),
    env,
  );
  assert.equal(response.status, 204);
  assert.deepEqual(forwards, [
    ["https://hub/events", { headers: { Upgrade: "websocket" } }],
  ]);
});

test("Snapshot changes track intents, schedule, enabled albums and delivery", async (t) => {
  const { env, call, login, feed } = setup();
  const events = [];
  env.HUB = {
    idFromName: () => 1,
    get: () => ({
      fetch: (url, opts) => {
        if (url.endsWith("/notify")) events.push(JSON.parse(opts.body));
        return Response.json({ connected: true });
      },
    }),
  };
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-30T07:59:30Z"),
  });
  await login();
  await call("/api/upload", "POST", photo(1).form);
  assert.equal(events.at(-1).pending, false);
  await call("/api/display", "POST", { filepath: "Default/1.epdgz" });
  const tag = events.at(-1).tag;
  assert.match(tag, /^[a-f0-9]{64}$/);
  assert.equal(events.at(-1).pending, true);
  assert.equal(events.at(-1).at, 0);
  assert.equal((await feed({ "If-None-Match": '"' + tag + '"' })).status, 304);
  await call("/api/config", "POST", { auto_rotate: true });
  assert.deepEqual(events.at(-1), {
    pending: false,
    tag,
    at: Date.now() / 1000 + 30,
    rule: "0 9 *",
    list: tag.slice(0, 16),
    seq: false,
  });
  await call("/api/albums/enabled?name=Default", "PUT", { enabled: false });
  assert.equal(events.at(-1).list, "");
  t.mock.timers.tick(31000);
  await feed({ "If-None-Match": '"' + tag + '"' });
  assert.equal(events.at(-1).at, Date.now() / 1000 + 86399);
  await call("/api/config", "POST", { auto_rotate: false });
  assert.equal(events.at(-1).at, 0);
  assert.equal(events.at(-1).rule, "");
  assert.equal(
    (await (await call("/api/system-info")).json()).push_connected,
    true,
  );
});
