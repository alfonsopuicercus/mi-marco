export { MarcoHub } from "./hub.mjs";
import { snapshot } from "./snapshot.mjs";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  ready,
  signedIn,
  frameAuth,
  login,
  loginForm,
  protect,
} from "./access.mjs";
import {
  defaults,
  patchConfig,
  nextDue,
  nowInfo,
  processing,
  palette,
} from "./settings.mjs";

const MAX = 300_000_000; // D1 free: leave room for base64 expansion, index and current picture.
const pass = { status: "success" };
const json = (value = pass, status = 200) => Response.json(value, { status });
const fail = (status) =>
  json(
    { status: "error", error: "No se ha podido completar la solicitud." },
    status,
  );
function check(ok, status = 400) {
  if (!ok) throw Object.assign(Error("Invalid request"), { status });
}
const isName = (x) =>
  typeof x === "string" &&
  x.length > 0 &&
  Buffer.byteLength(x) <= 127 &&
  !x.startsWith(".") &&
  !x.includes("..") &&
  !/[/\\<>\u0000-\u001f]/u.test(x);
function parts(path) {
  const a = typeof path === "string" ? path.split("/") : [];
  check(a.length === 2 && a.every(isName));
  return a;
}
async function body(req) {
  const raw = await req.text();
  check(raw.length <= 16384, 413);
  try {
    const b = JSON.parse(raw);
    check(b !== null && typeof b === "object");
    return b;
  } catch {
    check(false);
  }
}
async function pair(req) {
  check(req.headers.get("content-type")?.startsWith("multipart/form-data"));
  let form;
  try {
    form = await req.formData();
  } catch {
    check(false);
  }
  const image = form.get("image"),
    thumbnail = form.get("thumbnail");
  check(
    isName(image?.name) &&
      isName(thumbnail?.name) &&
      /\.epdgz$/i.test(image.name) &&
      image.name.slice(0, -6) + ".jpg" === thumbnail.name,
  );
  check(image.size <= 200000 && thumbnail.size <= 450000, 413);
  const epd = Buffer.from(await image.arrayBuffer()),
    jpg = Buffer.from(await thumbnail.arrayBuffer());
  check(
    jpg[0] === 255 &&
      jpg[1] === 216 &&
      jpg[2] === 255 &&
      jpg.at(-2) === 255 &&
      jpg.at(-1) === 217,
  );
  // Stream to a bounded sink. An EE04 payload has exactly two pixels per byte.
  let size = 0;
  try {
    await image
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .pipeTo(
        new WritableStream({
          write(chunk) {
            size += chunk.byteLength;
            check(size <= 192000);
          },
        }),
      );
  } catch {
    check(false, 422);
  }
  check(size === 192000);
  const tag = '"' + createHash("sha256").update(epd).digest("hex") + '"';
  return {
    filename: image.name,
    thumbnail: thumbnail.name,
    epd: epd.toString("base64"),
    jpeg: jpg.toString("base64"),
    bytes: epd.length + jpg.length,
    tag,
  };
}
function binary(data, type, extra = {}) {
  check(data, 404);
  return new Response(Buffer.from(data, "base64"), {
    headers: { "Content-Type": type, ...extra },
  });
}
const sql = (db, q, ...args) =>
  args.length ? db.prepare(q).bind(...args) : db.prepare(q);
const first = (db, q, ...args) => sql(db, q, ...args).first();
const rows = async (db, q, ...args) =>
  (await sql(db, q, ...args).all()).results;
const run = (db, q, ...args) => sql(db, q, ...args).run();
const configOf = (row) => (row.config ? JSON.parse(row.config) : defaults());
const state = (db) =>
  first(
    db,
    "SELECT config,due,selected,tag,confirmed,seen FROM frame WHERE id=1",
  );
const used = async (db) =>
  (await first(db, "SELECT coalesce(sum(bytes),0) AS size FROM photos")).size;

// Keep the desired picture even if its album entry is subsequently removed.
async function selectPhoto(db, id, due, guard = null) {
  let clause = "",
    params = [id, due, id];
  if (guard) {
    clause = " AND due=? AND selected IS ? AND tag IS ? AND config IS ?";
    params.push(guard.due, guard.selected, guard.tag, guard.config);
  }
  const w = await run(
    db,
    "UPDATE frame SET (selected,epd,jpeg,tag)=(SELECT id,epd,jpeg,tag FROM photos WHERE id=?),due=?,confirmed=NULL WHERE id=1 AND EXISTS(SELECT 1 FROM photos WHERE id=?)" +
      clause,
    ...params,
  );
  return w.meta.changes > 0;
}
async function advance(db, s, now, scheduled = false) {
  const cfg = configOf(s),
    due = nextDue(cfg, now);
  const enabled = await rows(
    db,
    "SELECT p.id FROM photos p JOIN albums a ON p.album=a.name WHERE a.enabled=1 ORDER BY a.rowid,p.id",
  );
  if (!enabled.length) {
    if (!scheduled) check(false, 409);
    await run(db, "UPDATE frame SET due=? WHERE id=1 AND due=?", due, s.due);
    return;
  }
  const current = enabled.findIndex((i) => i.id === s.selected);
  let index = (current + 1) % enabled.length;
  if (cfg.sd_rotation_mode === "random") {
    const pool = enabled.length - (current >= 0 && enabled.length > 1 ? 1 : 0);
    index = Math.floor(Math.random() * pool);
    if (current >= 0 && index >= current && enabled.length > 1) index++;
  }
  const ok = await selectPhoto(
    db,
    enabled[index].id,
    due,
    scheduled ? s : null,
  );
  if (!scheduled) check(ok, 409);
}

// Only the frame can fetch panel bytes. Its .8 firmware echoes the ETag
// after a successful refresh. A normal HTTP download alone is not an ACK.
async function feed(req, env, now) {
  const db = env.DB;
  let s = await state(db);
  const trigger = req.headers.get("X-Rotation-Trigger");
  const prior = req.headers.get("If-None-Match");
  if (s.due !== null && s.due <= now) {
    await advance(db, s, now, true);
    await notify(env);
    s = await state(db);
  } else if (trigger === "rotate_button" || trigger === "api") {
    await advance(db, s, now);
    await notify(env);
    s = await state(db);
  }
  if (s.tag && prior === s.tag) {
    if (s.confirmed !== s.tag || now - (s.seen || 0) >= 240)
      await run(
        db,
        "UPDATE frame SET confirmed=tag,seen=? WHERE id=1 AND tag=?",
        now,
        s.tag,
      );
    return new Response(null, { status: 304, headers: { ETag: s.tag } });
  }
  if (!s.seen || now - s.seen >= 240)
    await run(db, "UPDATE frame SET seen=? WHERE id=1", now);
  if (!s.tag) return new Response(null, { status: 304 });
  // Once confirmed, an empty tag from the frame means a local picture took
  // over (e.g. KEY2). Keep it until a new explicit choice or scheduled slot.
  if (!prior && s.confirmed === s.tag) {
    await run(
      db,
      "UPDATE frame SET confirmed='local' WHERE id=1 AND tag=? AND confirmed=tag",
      s.tag,
    );
    return new Response(null, { status: 304 });
  }
  if (s.confirmed === "local" && !prior)
    return new Response(null, { status: 304 });
  const data = await first(db, "SELECT epd,tag FROM frame WHERE id=1");
  return binary(data.epd, "application/x-epdgz", { ETag: data.tag });
}

function hub(env) {
  return env.HUB.get(env.HUB.idFromName("family-frame"));
}
async function notify(env) {
  if (!env.HUB) return;
  try {
    const response = await hub(env).fetch("https://hub/notify", {
      method: "POST",
      body: await snapshot(env.DB),
    });
    if (!response.ok) throw new Error();
  } catch {
    // The intent is durable in D1. On reconnect the frame receives the latest
    // complete snapshot. Retrying a failed POST here could rotate twice.
    console.warn("Frame notification unavailable");
  }
}
async function connected(env) {
  if (!env.HUB) return false;
  try {
    return (
      (await (await hub(env).fetch("https://hub/status")).json()).connected ===
      true
    );
  } catch {
    return false;
  }
}
async function api(req, url, env, now) {
  const db = env.DB;
  const q = url.searchParams,
    k = req.method + " " + url.pathname.slice(5);
  const name = q.get("name");
  const album = q.get("album") ?? "Default";
  switch (k) {
    case "GET system-info": {
      const s = await state(db);
      return json({
        device_name: "Mi marco",
        board_name: "seeedstudio_xiao_ee04",
        panel: "7in3_spectra6",
        display_type: "spectra6",
        width: 800,
        height: 480,
        version: "Mi marco",
        push_connected: await connected(env),
        project_name: "esp32-photoframe",
        device_id: "",
        has_flash_storage: true,
        has_sdcard: false,
        sdcard_inserted: false,
        storage_total: MAX,
        storage_used: await used(db),
        last_crash: null,
        cloud_state:
          !s.tag || s.confirmed === "local"
            ? "idle"
            : s.confirmed === s.tag
              ? "downloaded"
              : "waiting",
        last_contact: s.seen,
      });
    }
    case "GET config":
      return json(configOf(await state(db)));
    case "PATCH config":
    case "POST config": {
      const cfg = patchConfig(configOf(await state(db)), await body(req));
      await run(
        db,
        "UPDATE frame SET config=?,due=? WHERE id=1",
        JSON.stringify(cfg),
        nextDue(cfg, now),
      );
      return json();
    }
    case "GET time":
      return json(nowInfo(configOf(await state(db)), now));
    case "POST keep_alive":
      return json({ status: "ok" });
    case "GET battery":
      return json({ battery_connected: false });
    case "GET settings/processing":
    case "GET settings/palette": {
      const p = k.endsWith("palette") ? "palette" : "processing";
      const value = (
        await first(db, "SELECT " + p + " AS data FROM frame WHERE id=1")
      ).data;
      return json(
        value ? JSON.parse(value) : p === "palette" ? palette() : processing(),
      );
    }
    case "POST settings/processing":
    case "POST settings/palette":
    case "DELETE settings/palette":
    case "DELETE settings/processing": {
      const p = k.endsWith("palette") ? "palette" : "processing";
      const value =
        req.method === "DELETE" ? null : JSON.stringify(await body(req));
      await run(db, "UPDATE frame SET " + p + "=? WHERE id=1", value);
      return json();
    }
    case "GET albums": {
      const items = await rows(
        db,
        "SELECT a.name,a.enabled,count(p.id) AS image_count FROM albums a LEFT JOIN photos p ON p.album=a.name GROUP BY a.rowid ORDER BY a.rowid",
      );
      return json(items.map((i) => ({ ...i, enabled: !!i.enabled })));
    }
    case "POST albums": {
      const { name: n } = await body(req);
      check(isName(n));
      check(
        (await run(db, "INSERT OR IGNORE INTO albums(name) VALUES(?)", n)).meta
          .changes,
        409,
      );
      return json();
    }
    case "DELETE albums":
      check(isName(name) && name !== "Default");
      check(
        (await run(db, "DELETE FROM albums WHERE name=?", name)).meta.changes,
        404,
      );
      return json();
    case "PUT albums/enabled": {
      const { enabled } = await body(req);
      check(typeof enabled === "boolean" && isName(name));
      check(
        (
          await run(
            db,
            "UPDATE albums SET enabled=? WHERE name=?",
            Number(enabled),
            name,
          )
        ).meta.changes,
        404,
      );
      return json();
    }
    case "GET images":
      check(isName(album));
      return json(
        await rows(
          db,
          "SELECT album,filename,thumbnail FROM photos WHERE album=? ORDER BY id",
          album,
        ),
      );
    case "GET image": {
      const [a, file] = parts(q.get("filepath")),
        jpg = /\.jpg$/i.test(file);
      const p = await first(
        db,
        jpg
          ? "SELECT jpeg AS data FROM photos WHERE album=? AND thumbnail=?"
          : "SELECT epd AS data FROM photos WHERE album=? AND filename=?",
        a,
        file,
      );
      return binary(p?.data, jpg ? "image/jpeg" : "application/octet-stream");
    }
    case "GET current-epd":
      return binary(
        (await first(db, "SELECT epd FROM frame WHERE id=1")).epd,
        "application/octet-stream",
      );
    case "GET current_image":
      return binary(
        (await first(db, "SELECT jpeg FROM frame WHERE id=1")).jpeg,
        "image/jpeg",
      );
    case "POST upload":
    case "POST display-image": {
      check(isName(album));
      const p = await pair(req);
      if (k === "POST display-image") {
        await run(
          db,
          "UPDATE frame SET selected=NULL,epd=?,jpeg=?,tag=?,confirmed=NULL WHERE id=1",
          p.epd,
          p.jpeg,
          p.tag,
        );
        return json();
      }
      check((await used(db)) + p.bytes <= MAX, 507);
      const saved = await run(
        db,
        "INSERT OR IGNORE INTO photos(album,filename,thumbnail,epd,jpeg,bytes,tag) SELECT name,?,?,?,?,?,? FROM albums WHERE name=?",
        p.filename,
        p.thumbnail,
        p.epd,
        p.jpeg,
        p.bytes,
        p.tag,
        album,
      );
      check(saved.meta.changes === 1, 409);
      return json({
        ...pass,
        filepath: "/storage/images/" + album + "/" + p.filename,
      });
    }
    case "POST move":
    case "POST delete":
    case "POST display": {
      const b = await body(req),
        [a, f] = parts(b.filepath);
      if (k === "POST move") {
        check(isName(b.album) && b.album !== a);
        check(
          (
            await run(
              db,
              "UPDATE OR IGNORE photos SET album=? WHERE album=? AND filename=? AND EXISTS(SELECT 1 FROM albums WHERE name=?)",
              b.album,
              a,
              f,
              b.album,
            )
          ).meta.changes,
          409,
        );
      } else if (k === "POST delete") {
        check(
          (
            await run(
              db,
              "DELETE FROM photos WHERE album=? AND filename=?",
              a,
              f,
            )
          ).meta.changes,
          404,
        );
      } else {
        const p = await first(
          db,
          "SELECT id FROM photos WHERE album=? AND filename=?",
          a,
          f,
        );
        check(p && (await selectPhoto(db, p.id, (await state(db)).due)), 404);
      }
      return json();
    }
    case "POST rotate":
      await advance(db, await state(db), now);
      return json();
    default:
      return fail(404);
  }
}
async function route(req, env) {
  const url = new URL(req.url),
    path = url.pathname,
    now = Math.floor(Date.now() / 1000);
  if (!ready(env)) return fail(503);
  if (req.method !== "GET" && req.headers.get("Origin") !== url.origin)
    return fail(403);
  if (Number(req.headers.get("Content-Length") || 0) > 800000) return fail(413);
  if (path === "/frame" && req.method === "GET") {
    if (!frameAuth(req, env)) return fail(401);
    return feed(req, env, now);
  }
  if ((path === "/login" || path === "/logout") && req.method === "POST")
    return login(req, env);
  if (path === "/apple-touch-icon.png" && req.method === "GET")
    return env.ASSETS.fetch(req);
  if (!signedIn(req, env))
    return path === "/" && req.method === "GET" ? loginForm() : fail(401);
  if (path.startsWith("/api/")) {
    const response = await api(req, url, env, now);
    if (
      response.ok &&
      req.method !== "GET" &&
      /^\/api\/(?:display|display-image|rotate|config|upload|move|delete|albums|albums\/enabled)$/.test(
        path,
      )
    )
      await notify(env);
    return response;
  }
  if (req.method !== "GET") return fail(405);
  if (path === "/" || path === "/original")
    url.pathname = path === "/" ? "/index.html" : "/original.html";
  else if (
    !path.startsWith("/assets/") &&
    !["/icon.svg", "/measurement_sample.jpg"].includes(path)
  )
    return fail(404);
  return env.ASSETS.fetch(new Request(url, req));
}
export default {
  async fetch(request, env) {
    try {
      if (new URL(request.url).pathname === "/events") {
        if (!env.HUB || !ready(env)) return protect(fail(503));
        if (
          request.method !== "GET" ||
          request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
        )
          return protect(fail(426));
        // A device, never a browser. Authenticate in the first text message
        // after TLS and the upgrade, so redirects cannot forward credentials.
        if (request.headers.has("Origin")) return protect(fail(403));
        return await hub(env).fetch("https://hub/events", {
          headers: { Upgrade: "websocket" },
        });
      }
      return protect(await route(request, env));
    } catch (e) {
      return protect(
        fail(
          Number.isInteger(e.status) && e.status >= 400 && e.status <= 599
            ? e.status
            : 500,
        ),
      );
    }
  },
};
