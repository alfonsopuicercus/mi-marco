import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { importLibrary } from "./import-library.mjs";

const origin = "https://mi-marco.synthetic.workers.dev";
const digest = (data) => createHash("sha256").update(data).digest("hex");
const testCode = "synthetic + café & test";
const session = "__Host-marco=synthetic";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "marco-fake-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name, data) =>
    writeFileSync(join(dir, name), data, { mode: 0o600 });
  const codePath = join(dir, "test-code");
  file("test-code", testCode + "\n");
  mkdirSync(join(dir, "blobs"), { mode: 0o700 });
  function add(bytes) {
    const sha256 = digest(bytes);
    const path = "blobs/" + sha256;
    file(path, bytes);
    return { path, sha256, bytes: bytes.length };
  }
  function picture(name, ink) {
    return {
      filename: name + ".epdgz",
      thumbnail: name + ".jpg",
      epd: add(gzipSync(Buffer.alloc(192000, ink))),
      jpeg: add(Buffer.from([255, 216, 255, 239, ink, 255, 217])),
    };
  }
  const first = picture("z", 0x11),
    second = picture("a", 0x15);
  const doc = {
    format: "mi-marco-export-v1",
    firmware: "v2.26.0-marco.9",
    albums: [
      { name: "Default", enabled: false, images: [] },
      { name: "Año + 1", enabled: true, images: [first, second] },
      { name: "B", enabled: false, images: [first] },
    ],
    current: { epd: second.epd, jpeg: second.jpeg },
  };
  function save() {
    const raw = JSON.stringify(doc);
    file("manifest.json", raw);
    file("manifest.sha256", digest(raw) + "\n");
  }
  save();

  const state = {
    albums: [{ name: "Default", enabled: true, images: [] }],
    current: null,
    calls: 0,
    writes: [],
    fail: null,
    corrupt: false,
  };
  const request = async (target, options) => {
    state.calls++;
    const url = new URL(target);
    assert.equal(url.origin, origin);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Origin, origin);
    const route = options.method + " " + url.pathname;
    if (route === "POST /login") {
      assert.equal(
        options.headers["Content-Type"],
        "application/x-www-form-urlencoded",
      );
      assert.deepEqual([...options.body.entries()], [["code", testCode]]);
      assert.equal(options.headers.Cookie, undefined);
      return new Response(null, {
        status: 303,
        headers: {
          "Set-Cookie": session + "; Path=/; HttpOnly; Secure; SameSite=Lax",
          Location: "/",
        },
      });
    }
    assert.equal(options.headers.Cookie, session);
    const get = (name) => state.albums.find((a) => a.name === name);
    const album = get(url.searchParams.get("album"));
    const json = Response.json;
    const find = (path) => {
      const [a, name] = path.split("/");
      const p = get(a).images.find(
        (item) => item.filename === name || item.thumbnail === name,
      );
      return name === p.filename ? p.epd : p.jpeg;
    };
    if (options.method !== "GET") state.writes.push(route);
    if (state.fail === route) return new Response(null, { status: 503 });
    switch (route) {
      case "GET /api/albums":
        return json(
          state.albums.map(({ name, enabled }) => ({ name, enabled })),
        );
      case "GET /api/images":
        return json(
          album.images.map(({ filename, thumbnail }) => ({
            album: album.name,
            filename,
            thumbnail,
          })),
        );
      case "GET /api/image":
        return new Response(find(url.searchParams.get("filepath")));
      case "POST /api/albums":
        state.albums.push({
          name: JSON.parse(options.body).name,
          enabled: false,
          images: [],
        });
        break;
      case "PUT /api/albums/enabled":
        get(url.searchParams.get("name")).enabled = JSON.parse(
          options.body,
        ).enabled;
        break;
      case "POST /api/upload": {
        assert.equal(options.headers["If-None-Match"], "*");
        const img = options.body.get("image"),
          thumb = options.body.get("thumbnail");
        assert.ok(!album.images.some((p) => p.filename === img.name));
        const epd = Buffer.from(await img.arrayBuffer());
        const jpeg = Buffer.from(await thumb.arrayBuffer());
        if (state.corrupt) jpeg[4]++;
        album.images.push({
          filename: img.name,
          thumbnail: thumb.name,
          epd,
          jpeg,
        });
        break;
      }
      case "GET /api/current-epd":
        return state.current
          ? new Response(state.current)
          : new Response(null, { status: 404 });
      case "POST /api/display":
        state.current = find(JSON.parse(options.body).filepath);
        break;
      default:
        assert.fail("Unexpected method or endpoint");
    }
    return json({ status: "success" });
  };
  const args = ["--code-file", codePath, "--export", dir, "--origin", origin];
  const run = (...more) => importLibrary([...args, ...more], request);
  return { run, state, args, request, doc, save, codePath, file };
}

test("all JPEGs, EPDs, flags, disabled albums, original order and duplicate memberships survive", async (t) => {
  const { run, state } = fixture(t);
  const result = await run();
  assert.deepEqual(result, {
    albums: 3,
    pairs: 3,
    uploaded: 3,
    currentVerified: false,
  });
  assert.equal(state.current, null);
  assert.deepEqual(
    state.albums.map((a) => a.enabled),
    [false, true, false],
  );
  assert.deepEqual(
    state.albums[1].images.map((p) => p.filename),
    ["z.epdgz", "a.epdgz"],
  );
  state.writes = [];
  assert.equal((await run()).uploaded, 0);
  await run("--verify-only");
  assert.deepEqual(state.writes, []);
});

test("current selection requires explicit opt-in, exact match and readback", async (t) => {
  const { run, state, doc, save } = fixture(t);
  await run();
  state.writes = [];
  await assert.rejects(
    run("--verify-only", "--select-current"),
    /Current panel mismatch/,
  );
  assert.equal((await run("--select-current")).currentVerified, true);
  assert.equal(digest(state.current), doc.current.epd.sha256);
  await run("--select-current");
  await run("--select-current", "--verify-only");
  assert.deepEqual(state.writes, ["POST /api/display"]);
  doc.current.epd = null;
  save();
  await assert.rejects(run("--select-current"), /no album match/);
});

test("interrupted import resumes only missing entries", async (t) => {
  const { run, state } = fixture(t);
  state.fail = "POST /api/upload";
  await assert.rejects(run(), /503/);
  assert.equal(state.albums.length, 2);
  state.fail = null;
  await run();
  state.albums[1].images.pop();
  state.writes = [];
  await assert.rejects(run("--verify-only"), /Unexpected remote/);
  assert.deepEqual(state.writes, []);
  assert.equal((await run()).uploaded, 1);
  assert.deepEqual(state.writes, ["POST /api/upload"]);
});

test("content and membership conflicts block even earlier writes", async (t) => {
  const { run, state } = fixture(t);
  await run();
  state.writes = [];
  state.albums[0].enabled = true;
  const target = state.albums[2].images[0];
  for (const kind of ["jpeg", "epd"]) {
    target[kind][0] ^= 1;
    await assert.rejects(run(), /Remote file mismatch/);
    target[kind][0] ^= 1;
  }
  state.albums[1].images.reverse();
  await assert.rejects(run(), /Unexpected remote/);
  state.albums[1].images.reverse();
  state.albums.push({ name: "Extra", enabled: false, images: [] });
  await assert.rejects(run(), /Unexpected remote/);
  assert.deepEqual(state.writes, []);
});

test("remote corruption after upload prevents display selection", async (t) => {
  const { run, state } = fixture(t);
  state.corrupt = true;
  await assert.rejects(run("--select-current"), /Remote file mismatch/);
  assert.equal(state.current, null);
});

test("preflight rejects unsafe destinations, exposed credentials or altered exports before login", async (t) => {
  const { run, args, state, request, file, doc, codePath } = fixture(t);
  for (const bad of [
    "http://mi-marco.synthetic.workers.dev",
    "https://other.invalid",
    origin + "/x",
    origin + "@example.org",
    "http://localhost.example",
  ]) {
    await assert.rejects(
      importLibrary([...args.slice(0, -1), bad], request),
      /origin/,
    );
  }
  chmodSync(codePath, 0o644);
  await assert.rejects(run(), /owner-only/);
  chmodSync(codePath, 0o600);
  file(doc.current.jpeg.path, "corruption");
  await assert.rejects(run(), /Invalid local export/);
  assert.equal(state.calls, 0);
});

test("no API calls after failed login or missing Secure session", async (t) => {
  const { args } = fixture(t);
  for (const status of [303, 401]) {
    const fake = async (target) => {
      assert.equal(target, origin + "/login");
      return new Response(null, {
        status,
        headers: { "Set-Cookie": session + "; HttpOnly" },
      });
    };
    await assert.rejects(importLibrary(args, fake), /login failed/);
  }
});
