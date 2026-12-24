// Local, volatile EE04 double. Run from the checkout with Node 22+:
// node marco/fixture.mjs [--empty] [--hotspot] [--port 46819]
// No firmware, hardware, runtime packages or external requests.
import {
  defaultProcessing,
  defaultPalette,
} from "../webapp/e2e/mock-frame/state.mjs";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const flashSize = 0x1000000 - 0x720000;
const panelBytes = (800 * 480) / 2;
const madrid = "CET-1CEST,M3.5.0,M10.5.0/3";
const success = { status: "success" };
const read = (file) => readFileSync(new URL(file, import.meta.url));

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function validName(name) {
  return (
    typeof name === "string" &&
    name &&
    !name.startsWith(".") &&
    !name.includes("..") &&
    !/[\/\\\0]/.test(name) &&
    Buffer.byteLength(name) <= 127
  );
}

function demoImages() {
  // Repository samples only. The gallery reads JPEGs; the seed panel payloads
  // are blank stand-ins. For user uploads we keep both actual files in RAM.
  const blank = gzipSync(Buffer.alloc(panelBytes, 0x11));
  const samples = [
    ["taipei", "../.img/taipei101.jpg"],
    ["paisaje", "../process-cli/test/test-albums/Default/landscape.jpg"],
    ["postal", "../.img/sample.jpg"],
    ["recuerdo", "../webapp/e2e/fixtures/photo.jpg"],
    ["viaje", "../process-cli/test/test-albums/Default/portrait.jpg"],
  ];
  return samples.map(([name, path]) => ({
    filename: name + ".epdgz",
    thumbnail: name + ".jpg",
    data: blank,
    jpg: read(path),
  }));
}

async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 5 * 1024 * 1024, "Payload too large", 413);
    chunks.push(chunk);
  }
  return new Response(Buffer.concat(chunks), { headers: req.headers });
}

async function uploadParts(req) {
  check(
    req.headers["content-type"]?.startsWith("multipart/form-data"),
    "Multipart required",
  );
  const parts = await (await bodyOf(req)).formData();
  const image = parts.get("image");
  const thumbnail = parts.get("thumbnail");
  check(image?.name && thumbnail?.name, "Expected image and thumbnail");
  const stem = image.name.replace(/\.epdgz$/i, "");
  check(
    stem !== image.name && validName(stem) && Buffer.byteLength(stem) < 120,
    "Invalid EPDGZ name",
  );
  const data = Buffer.from(await image.arrayBuffer());
  const jpg = Buffer.from(await thumbnail.arrayBuffer());
  check(
    jpg[0] === 255 &&
      jpg[1] === 216 &&
      jpg.at(-2) === 255 &&
      jpg.at(-1) === 217,
    "Invalid JPEG thumbnail",
  );
  let raw;
  try {
    raw = gunzipSync(data, { maxOutputLength: panelBytes });
  } catch {
    check(false, "Invalid or oversized EPDGZ");
  }
  check(raw.length === panelBytes, "Expected 192000 bytes of panel data");
  return { filename: stem + ".epdgz", thumbnail: stem + ".jpg", data, jpg };
}

function updateConfig(config, patch) {
  const next = { ...config, ...patch };
  // Match v2.26's aliases for clients which still send legacy keys.
  const schedules = structuredClone(next.rotate_schedules);
  check(Array.isArray(schedules) && schedules.length, "Missing schedules");
  if (!patch.rotate_schedules) {
    if (patch.rotate_cron)
      schedules.splice(0, schedules.length, {
        ...schedules[0],
        cron: patch.rotate_cron,
      });
    for (const s of schedules) {
      if (patch.sd_rotation_mode !== undefined)
        s.order = patch.sd_rotation_mode;
      if (patch.rotation_mode !== undefined) s.source = patch.rotation_mode;
    }
  }
  for (const [i, s] of schedules.entries()) {
    check(
      Array.isArray(s.cron) &&
        s.cron.length &&
        s.cron.every(
          (c) => typeof c === "string" && c.trim().split(/\s+/).length === 3,
        ),
      "Expected three-field cron",
    );
    check(
      s.id === undefined ||
        (typeof s.id === "string" && /^(?:[0-9a-f]{8})?$/.test(s.id)),
      "Invalid schedule id",
    );
    const saved = config.rotate_schedules.find((old) => old.id === s.id);
    s.id ||= i.toString(16).padStart(8, "0");
    s.source ??= saved?.source ?? "storage";
    s.order ??= saved?.order ?? "random";
    check(
      ["random", "sequential"].includes(s.order) &&
        ["storage", "url"].includes(s.source),
      "Invalid schedule",
    );
  }
  const rules = schedules.flatMap((s) => s.cron);
  check(rules.length <= 7, "Too many rules");
  check(
    new Set(schedules.map((s) => s.id)).size === schedules.length,
    "Duplicate schedule id",
  );
  return {
    ...next,
    rotate_schedules: schedules,
    rotate_cron: rules,
    rotation_mode: schedules[0].source,
    sd_rotation_mode: schedules[0].order,
  };
}

export function createFixture({ empty = false, hotspot = false } = {}) {
  const samples = empty ? [] : demoImages();
  const albums = new Map([["Default", { enabled: empty, images: [] }]]);
  if (!empty) {
    albums.set("Familia", { enabled: true, images: samples });
    albums.set("Viajes", {
      enabled: false,
      images: samples.slice(1, 3).map((photo) => ({ ...photo })),
    });
  }
  let current = samples[0];
  let clockOffset = 0;
  let config = {
    device_name: "Marco",
    wifi_mode: hotspot ? "hotspot" : "sta",
    wifi_ssid: hotspot ? "" : "Demo",
    ip_mode: "dhcp",
    http_auth_enabled: false,
    display_orientation: "landscape",
    display_rotation_deg: 0,
    timezone: madrid,
    auto_update: false,
    deep_sleep_enabled: false,
    auto_rotate: !empty,
    rotate_cron: ["0 9 *"],
    rotation_mode: "storage",
    sd_rotation_mode: "random",
    rotate_schedules: [
      {
        id: "00000000",
        cron: ["0 9 *"],
        source: "storage",
        order: "random",
        url: "",
        access_token: "",
        http_header_key: "",
        http_header_value: "",
        save_downloaded_images: true,
        manage_config: false,
      },
    ],
  };
  const allPhotos = () => [...albums.values()].flatMap((a) => a.images);
  const bytes = (p) => (p ? p.data.length + p.jpg.length : 0);
  const usage = () => 4096 + allPhotos().reduce((n, p) => n + bytes(p), 0);
  const find = (filepath, field) => {
    check(
      typeof filepath === "string" && filepath.split("/").length === 2,
      "Invalid filepath",
    );
    const [album, filename] = filepath.split("/");
    return albums.get(album)?.images.find((p) => p[field] === filename);
  };

  return createServer(async (req, res) => {
    const send = (body, type = "application/json", status = 200) => {
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
      });
      res.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    const json = async () => (await bodyOf(req)).json();
    try {
      const { pathname, searchParams } = new URL(req.url, "http://localhost");
      const album = searchParams.get("album") ?? "Default";
      const name = searchParams.get("name");
      switch (req.method + " " + pathname) {
        case "GET /":
        case "GET /index.html":
          return send(read("./index.html"), "text/html; charset=utf-8");
        case "GET /original":
        case "GET /original/":
          return send(
            "<!doctype html><title>PhotoFrame</title><h1>PhotoFrame · original UI fixture</h1>",
            "text/html; charset=utf-8",
          );
        case "GET /api/system-info":
          return send({
            board_name: "seeedstudio_xiao_ee04",
            panel: "7in3_spectra6",
            display_type: "spectra6",
            width: 800,
            height: 480,
            wakeup_key_name: "Button 3",
            version: "v2.26.0",
            project_name: "esp32-photoframe",
            device_id: "aabbccddeeff",
            has_flash_storage: true,
            has_sdcard: false,
            sdcard_inserted: false,
            storage_total: flashSize,
            storage_used: usage(),
            last_crash: null,
          });
        case "GET /api/settings/processing":
          return send(defaultProcessing());
        case "GET /api/settings/palette":
          return send(defaultPalette());
        case "GET /api/config":
          return send(config);
        case "POST /api/config":
        case "PATCH /api/config":
          config = updateConfig(config, await json());
          return send(success);
        case "GET /api/time": {
          const now = new Date(Date.now() + clockOffset);
          const time = now.toLocaleString("sv-SE", {
            timeZone: config.timezone === madrid ? "Europe/Madrid" : "UTC",
          });
          return send({
            time,
            timestamp: Math.floor(now / 1000),
            timezone: config.timezone,
          });
        }
        case "POST /api/time": {
          const { timestamp } = await json();
          check(
            hotspot && Number.isFinite(timestamp) && timestamp >= 1704067200,
            "Clock requires hotspot mode",
            409,
          );
          clockOffset = timestamp * 1000 - Date.now();
          return send(success);
        }
        case "GET /api/albums":
          return send(
            [...albums].map(([name, a]) => ({ name, enabled: a.enabled })),
          );
        case "POST /api/albums": {
          const { name } = await json();
          check(validName(name), "Invalid album name");
          check(!albums.has(name), "Failed to create album", 500);
          albums.set(name, { enabled: false, images: [] });
          return send(success);
        }
        case "PUT /api/albums/enabled": {
          const { enabled } = await json();
          check(
            albums.has(name) && typeof enabled === "boolean",
            "Invalid album or enabled field",
          );
          albums.get(name).enabled = enabled;
          return send(success);
        }
        case "GET /api/images":
          check(searchParams.has("album") && validName(album), "Invalid album");
          check(albums.has(album), "Failed to open album directory", 500);
          return send(
            albums.get(album).images.map(({ filename, thumbnail }) => ({
              album,
              filename,
              thumbnail,
            })),
          );
        case "GET /api/image": {
          const file = searchParams.get("filepath") || "";
          const thumb = find(file, "thumbnail");
          if (thumb) return send(thumb.jpg, "image/jpeg");
          const image = find(file, "filename");
          check(image, "Image not found", 404);
          return send(image.data, "application/octet-stream");
        }
        case "GET /api/current-epd":
          check(current?.data, "No panel data", 404);
          return send(current.data, "application/octet-stream");
        case "GET /api/current_image":
          check(current, "No image currently displayed", 404);
          return send(current.jpg, "image/jpeg");
        case "POST /api/upload": {
          check(validName(album), "Invalid album");
          const photo = await uploadParts(req);
          const target = albums.get(album) ?? { enabled: false, images: [] };
          const i = target.images.findIndex(
            (p) => p.filename === photo.filename,
          );
          check(
            usage() + bytes(photo) - bytes(target.images[i]) <= flashSize,
            "Storage full",
            507,
          );
          if (i < 0) target.images.push(photo);
          else target.images[i] = photo;
          albums.set(album, target);
          return send({
            ...success,
            filepath: "/storage/images/" + album + "/" + photo.filename,
          });
        }
        case "POST /api/display": {
          const { filepath } = await json();
          const photo = find(filepath, "filename");
          check(photo, "Failed to display image", 500);
          current = photo;
          return send(success);
        }
        case "POST /api/delete": {
          const { filepath } = await json();
          const photo = find(filepath, "filename");
          check(photo, "Failed to delete file", 500);
          const { images } = albums.get(filepath.split("/")[0]);
          images.splice(images.indexOf(photo), 1);
          // The panel keeps its pixels but both preview endpoints depend on
          // the files in the album that was displayed.
          if (current === photo) current = null;
          return send(success);
        }
        case "POST /api/rotate": {
          // Deterministic order, even when the real frame would shuffle.
          check(
            hotspot || config.rotation_mode === "storage",
            "No URL fetch in local tests",
            502,
          );
          const images = [...albums.values()]
            .filter((a) => a.enabled)
            .flatMap((a) => a.images);
          check(images.length, "No enabled photos", 502);
          current = images[(images.indexOf(current) + 1) % images.length];
          return send({ ...success, message: "Image rotation triggered" });
        }
        case "POST /api/keep_alive":
          return send({ status: "ok" });
        default:
          return send({ error: "Not found" }, "application/json", 404);
      }
    } catch (error) {
      send(
        { status: "error", message: error.message, error: error.message },
        "application/json",
        error.status ?? 400,
      );
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      empty: { type: "boolean" },
      hotspot: { type: "boolean" },
      port: { type: "string", default: "46819" },
    },
  });
  createFixture(values).listen(Number(values.port), "127.0.0.1", function () {
    console.log("Marco QA: http://localhost:" + this.address().port);
  });
}
