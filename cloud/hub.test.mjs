import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { MarcoHub } from "./hub.mjs";
import { snapshot } from "./snapshot.mjs";

const token = "7b".repeat(32);
const event = '{ "next": null, "tag": "demo" }';

function fakeSocket(readyState = 1) {
  return {
    readyState,
    sent: [],
    saved: { deadline: Date.now() + 30000 },
    serializeAttachment(value) {
      this.saved = structuredClone(value);
    },
    deserializeAttachment() {
      return structuredClone(this.saved);
    },
    send(text) {
      this.sent.push(text);
    },
    close(code) {
      this.code = code;
      this.readyState = 3;
    },
  };
}

function fixture(t, sockets = []) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const writes = [],
    reads = [];
  const DB = {
    prepare(query) {
      const stmt = db.prepare(query);
      let params = [];
      return {
        bind(...values) {
          params = values;
          return this;
        },
        run() {
          writes.push(query);
          return { meta: stmt.run(...params) };
        },
        first() {
          reads.push(query);
          return stmt.get(...params);
        },
        all() {
          reads.push(query);
          return { results: stmt.all(...params) };
        },
      };
    },
  };
  const ctx = {
    acceptWebSocket: (ws) => sockets.push(ws),
    getWebSockets: () => sockets,
    blockConcurrencyWhile: (fn) => fn(),
  };
  const env = { DB, FRAME_TOKEN: token };
  const instance = new MarcoHub(ctx, env);
  const call = (path, options) =>
    instance.fetch(new Request("https://hub.invalid" + path, options));
  const open = () => call("/events", { headers: { Upgrade: "WebSocket" } });
  const notify = (text) => call("/notify", { method: "POST", body: text });
  const status = async () => (await call("/status")).json();
  const auth = (ws) => instance.webSocketMessage(ws, "auth:" + token);
  return { instance, call, open, notify, status, auth, env, db, writes, reads };
}

test("upgrade sends nothing until auth; verified socket survives hibernation", async (t) => {
  const sockets = [];
  const hub = fixture(t, sockets);
  assert.deepEqual(await hub.status(), { connected: false });
  assert.equal((await hub.call("/events")).status, 426);

  // The Node response constructor has no 101 upgrade extension.
  const ResponseClass = globalThis.Response,
    Pair = globalThis.WebSocketPair;
  const client = {};
  try {
    globalThis.WebSocketPair = class {
      constructor() {
        this[0] = client;
        this[1] = fakeSocket();
      }
    };
    globalThis.Response = class extends ResponseClass {
      constructor(body, options) {
        if (options.status === 101) return options;
        super(body, options);
      }
    };
    const response = await hub.open();
    assert.equal(response.status, 101);
    assert.equal(response.webSocket, client);
  } finally {
    globalThis.Response = ResponseClass;
    if (Pair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = Pair;
  }
  const ws = sockets[0];
  assert.deepEqual(await hub.status(), { connected: false });
  assert.deepEqual(await (await hub.notify(event)).json(), {
    connected: false,
  });
  assert.deepEqual(ws.sent, []);
  assert.deepEqual(hub.reads, []);
  const fresh = fixture(t, sockets);
  await fresh.auth(ws);
  const initial = await snapshot(fresh.env.DB);
  assert.deepEqual(ws.sent, [initial]);
  assert.ok(!JSON.stringify(ws.saved).includes(token));
  const woke = fixture(t, sockets);
  assert.deepEqual(await woke.status(), { connected: true });
  assert.deepEqual(await (await woke.notify(event)).json(), {
    connected: true,
  });
  assert.deepEqual(ws.sent, [initial, event]);
  woke.instance.webSocketClose(ws, 1000, "", true);
  assert.deepEqual(await woke.status(), { connected: false });
  assert.deepEqual(await (await woke.notify(event)).json(), {
    connected: false,
  });
});

test("non-auth first frames close without a snapshot, notification, or database access", async (t) => {
  const sockets = [];
  const hub = fixture(t, sockets);
  for (const first of [
    "auth:",
    "auth:" + token.slice(1),
    "auth:" + token + " ",
    "auth: " + token,
    "auth:" + token + "\n",
    "auth:" + token.slice(1) + "\t",
    "auth:" + token.slice(1) + "\r",
    "auth:" + token.slice(1) + " ",
    "auth:" + token.slice(1) + "é",
    "auth:" + token.toUpperCase(),
    "auth:" + "f".repeat(64),
    "Auth:" + token,
    "local",
    "ack:" + token,
    "ping",
    new ArrayBuffer(16),
  ]) {
    const ws = fakeSocket();
    sockets.push(ws);
    await hub.instance.webSocketMessage(ws, first);
    assert.equal(ws.code, 4001);
    await hub.auth(ws);
    assert.deepEqual(ws.sent, []);
  }
  assert.deepEqual(hub.writes, []);
  assert.deepEqual(hub.reads, []);
  assert.deepEqual(await hub.status(), { connected: false });
});

test("missing secret, expired pending attempts and changed secrets fail closed", async (t) => {
  const expired = fakeSocket(),
    old = fakeSocket(),
    oldAck = fakeSocket(),
    oldNotify = fakeSocket();
  expired.saved.deadline = Date.now() - 1;
  const hub = fixture(t, [expired, old, oldAck, oldNotify]);
  await hub.auth(expired);
  assert.equal(expired.code, 4001);
  for (const ws of [old, oldAck, oldNotify]) await hub.auth(ws);
  hub.env.FRAME_TOKEN = "9d".repeat(32);
  await hub.instance.webSocketMessage(oldAck, "ack:" + token);
  assert.deepEqual(hub.writes, []);
  assert.deepEqual(await (await hub.notify(event)).json(), {
    connected: false,
  });
  assert.equal(oldNotify.sent.length, 1);
  assert.equal(old.code, 4001);
  assert.deepEqual(await hub.status(), { connected: false });
  delete hub.env.FRAME_TOKEN;
  assert.equal((await hub.open()).status, 503);
  assert.equal(
    (
      await fixture(
        t,
        Array.from({ length: 8 }, () => fakeSocket()),
      ).open()
    ).status,
    429,
  );
});

test("notify requires exactly one JSON line, bounds UTF-8 bytes and never rewrites the payload", async (t) => {
  const ws = fakeSocket();
  const hub = fixture(t, [ws]);
  await hub.auth(ws);
  ws.sent.length = 0;
  for (const invalid of [
    "",
    "not JSON",
    "{}{}",
    "{}\n",
    "[\n1]",
    JSON.stringify("á".repeat(512)),
  ]) {
    assert.equal((await hub.notify(invalid)).status, 400);
  }
  for (const path of ["/notify", "/elsewhere"])
    assert.equal((await hub.call(path)).status, 404);
  assert.equal((await hub.call("/events", { method: "POST" })).status, 404);
  assert.deepEqual(ws.sent, []);
  const edge = JSON.stringify("á".repeat(511));
  assert.equal((await hub.notify(edge)).status, 200);
  assert.deepEqual(ws.sent, [edge]);
});

test("pending and closed sockets are ignored and a broken socket cannot interrupt a broadcast", async (t) => {
  const pending = fakeSocket(),
    dead = fakeSocket(3),
    broken = fakeSocket(),
    first = fakeSocket(),
    second = fakeSocket();
  const hub = fixture(t, [pending, dead, broken, first, second]);
  for (const ws of [broken, first, second]) {
    await hub.auth(ws);
    ws.sent.length = 0;
  }
  broken.send = () => {
    throw Error("closing");
  };
  assert.deepEqual(await (await hub.notify(event)).json(), { connected: true });
  assert.equal(broken.code, 1011);
  assert.deepEqual(dead.sent, []);
  assert.deepEqual(pending.sent, []);
  assert.deepEqual(first.sent, [event]);
  assert.deepEqual(second.sent, [event]);
  hub.instance.webSocketError(first);
  hub.instance.webSocketClose(second);
  assert.deepEqual(await hub.status(), { connected: false });
});

test("matching ack confirms the quoted frame tag only; local preserves pending requests, no echoes", async (t) => {
  const ws = fakeSocket();
  const hub = fixture(t, [ws]);
  const { db, writes } = hub;
  const send = (message) => hub.instance.webSocketMessage(ws, message);
  const digest = "a0".repeat(32),
    etag = '"' + digest + '"';
  const inspect = () =>
    db.prepare("SELECT confirmed,seen FROM frame WHERE id=1").get();
  db.prepare("UPDATE frame SET tag=? WHERE id=1").run(etag);
  await hub.auth(ws);
  assert.equal(JSON.parse(ws.sent[0]).tag, digest);
  ws.sent.length = 0;
  for (const invalid of [
    "ping",
    "ack:" + etag,
    "ack:" + digest.toUpperCase(),
    "ack:" + digest + "\n",
    "ack:" + digest.slice(1),
    "ack:" + "g".repeat(64),
    new ArrayBuffer(8),
  ])
    await send(invalid);
  assert.deepEqual(writes, []);
  await send("ack:" + "f".repeat(64));
  await send("local");
  assert.equal(inspect().confirmed, null);
  assert.equal(inspect().seen, null);
  const now = Math.floor(Date.now() / 1000);
  await send("ack:" + digest);
  assert.equal(inspect().confirmed, etag);
  assert.ok(
    inspect().seen >= now && inspect().seen <= Math.floor(Date.now() / 1000),
  );
  await send("local");
  assert.equal(inspect().confirmed, "local");
  assert.deepEqual(ws.sent, []);
});
