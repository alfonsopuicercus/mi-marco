// Node 22+. Run only after the family approves the destination and photo transfer.
// node cloud/import-library.mjs --export DIR --origin URL --code-file FILE [--verify-only] [--select-current]
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

class ImportError extends Error {}
function check(ok, message = "Invalid local export.") {
  if (!ok) throw new ImportError(message);
}
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const enc = encodeURIComponent;
const usage =
  "Use --export DIR --origin URL --code-file FILE [--verify-only] [--select-current].";

function privateFile(path, limit = 1024 * 1024) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const s = fstatSync(fd);
    check(
      s.isFile() &&
        s.nlink === 1 &&
        s.uid === process.getuid() &&
        !(s.mode & 0o077) &&
        s.size > 0 &&
        s.size <= limit,
      "Use an owner-only private file of the expected size.",
    );
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readLibrary(folder) {
  for (const dir of [folder, join(folder, "blobs")]) {
    const s = lstatSync(dir);
    check(s.isDirectory() && s.uid === process.getuid() && !(s.mode & 0o077));
  }
  const bytes = privateFile(join(folder, "manifest.json"));
  check(
    privateFile(join(folder, "manifest.sha256")).toString() ===
      hash(bytes) + "\n",
  );
  const doc = JSON.parse(bytes);
  check(
    doc.format === "mi-marco-export-v1" &&
      ["v2.26.0-marco.8", "v2.26.0-marco.9"].includes(doc.firmware),
  );
  check(
    Array.isArray(doc.albums) && doc.albums[0]?.name === "Default",
    "Expected an export with Default first.",
  );
  // Validate everything before login. Keep these exact bytes for upload to avoid a second
  // unverified read of a changing local file. The EE04 flash library fits in 10 MiB.
  const data = new Map();
  let total = 0;
  function load(ref, panel) {
    check(typeof ref.sha256 === "string" && /^[a-f0-9]{64}$/.test(ref.sha256));
    check(ref.path === "blobs/" + ref.sha256);
    if (!data.has(ref.sha256)) {
      const file = privateFile(join(folder, "blobs", ref.sha256));
      total += file.length;
      check(total <= 16 * 1024 * 1024 && hash(file) === ref.sha256);
      data.set(ref.sha256, file);
    }
    const file = data.get(ref.sha256);
    check(file.length === ref.bytes);
    if (panel) {
      check(gunzipSync(file, { maxOutputLength: 192000 }).length === 192000);
    } else {
      check(
        file[0] === 255 &&
          file[1] === 216 &&
          file.at(-2) === 255 &&
          file.at(-1) === 217,
      );
    }
    return file;
  }
  function unique(name, seen) {
    check(
      typeof name === "string" &&
        name &&
        !name.startsWith(".") &&
        !name.includes("..") &&
        !/[\x00-\x1f\x7f/\\"]/.test(name) &&
        !seen.has(name),
    );
    seen.add(name);
  }
  const names = new Set();
  for (const a of doc.albums) {
    unique(a.name, names);
    check(typeof a.enabled === "boolean" && Array.isArray(a.images));
    const files = new Set();
    for (const p of a.images) {
      unique(p.filename, files);
      unique(p.thumbnail, files);
      check(
        p.filename.endsWith(".epdgz") &&
          p.thumbnail === p.filename.slice(0, -6) + ".jpg",
      );
      load(p.epd, true);
      load(p.jpeg, false);
    }
  }
  if (doc.current.epd !== null) load(doc.current.epd, true);
  if (doc.current.jpeg !== null) load(doc.current.jpeg, false);
  return { doc, data };
}

async function login(origin, code, request) {
  const send = (path, options) =>
    request(origin + path, {
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
      ...options,
    });
  const result = await send("/login", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ code }),
  });
  const cookies = result.headers
    .getSetCookie()
    .filter((v) => /;\s*Secure(?:;|$)/i.test(v));
  check(result.status === 303 && cookies.length === 1, "Private login failed.");
  const cookie = cookies[0].split(";", 1)[0];
  check(/^[^\s=;]+=[^\s;]+$/.test(cookie), "Invalid session.");
  return async (path, method = "GET", value, binary = false) => {
    const headers = { Origin: origin, Cookie: cookie };
    let body;
    if (value instanceof FormData) {
      headers["If-None-Match"] = "*";
      body = value;
    } else if (value !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(value);
    }
    const response = await send("/api/" + path, { method, headers, body });
    if (path === "current-epd" && response.status === 404) return null;
    check(
      response.ok,
      "Private API request failed (HTTP " + response.status + ").",
    );
    if (binary) return Buffer.from(await response.arrayBuffer());
    if (method === "GET") return response.json();
    await response.body?.cancel();
  };
}

// A previous run may have stopped after creating an album, uploading some files or
// updating a flag. Resume only from matching prefixes. Never delete or replace files.
async function inspect(api, albums, complete) {
  const remote = await api("albums");
  const conflict =
    "Unexpected remote albums, filenames, order or enabled flags.";
  check(
    Array.isArray(remote) &&
      remote.length > 0 &&
      remote.length <= albums.length,
    conflict,
  );
  if (complete) check(remote.length === albums.length, conflict);
  const plan = [];
  for (const [i, a] of albums.entries()) {
    const existing = remote[i];
    let count = 0;
    if (i < remote.length) {
      check(
        existing?.name === a.name && typeof existing.enabled === "boolean",
        conflict,
      );
      if (complete) check(existing.enabled === a.enabled, conflict);
      const images = await api("images?album=" + enc(a.name));
      check(
        Array.isArray(images) && images.length <= a.images.length,
        conflict,
      );
      count = images.length;
      if (complete) check(count === a.images.length, conflict);
      for (const [j, image] of images.entries()) {
        const p = a.images[j];
        check(
          image.album === a.name &&
            image.filename === p.filename &&
            image.thumbnail === p.thumbnail,
          conflict,
        );
        for (const [name, ref] of [
          [p.filename, p.epd],
          [p.thumbnail, p.jpeg],
        ]) {
          const file = await api(
            "image?filepath=" + enc(a.name + "/" + name),
            "GET",
            undefined,
            true,
          );
          check(
            file.length === ref.bytes && hash(file) === ref.sha256,
            "Remote file mismatch.",
          );
        }
      }
    }
    plan.push({ a, existing, count });
  }
  return plan;
}

export async function importLibrary(args, request = fetch) {
  const { values: opts } = parseArgs({
    args,
    options: {
      origin: { type: "string" },
      export: { type: "string" },
      "code-file": { type: "string" },
      "verify-only": { type: "boolean" },
      "select-current": { type: "boolean" },
    },
  });
  check(opts.origin && opts.export && opts["code-file"], usage);
  const origin = opts.origin.replace(/\/$/, "");
  check(
    (/^https:\/\/mi-marco\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(
      origin,
    ) ||
      /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(
        origin,
      )) &&
      new URL(origin).origin === origin,
    "Expected the private Mi marco workers.dev HTTPS origin or loopback.",
  );
  const code = privateFile(opts["code-file"], 8192)
    .toString()
    .replace(/\r?\n$/, "");
  check(code && !/[\r\n\0]/.test(code), "Invalid code file.");
  const { doc, data } = readLibrary(opts.export);
  const { albums, current } = doc;
  const verifyOnly = !!opts["verify-only"];
  let selected;
  if (opts["select-current"]) {
    for (const a of albums) {
      const match = a.images.find((p) => p.epd.sha256 === current.epd?.sha256);
      if (match) {
        selected = a.name + "/" + match.filename;
        break;
      }
    }
    check(
      selected,
      "Current panel is unavailable or has no album match. No action taken.",
    );
  }
  const api = await login(origin, code, request);
  const plan = await inspect(api, albums, verifyOnly);
  let uploaded = 0;
  if (!verifyOnly) {
    for (const { a, existing, count } of plan) {
      if (!existing) await api("albums", "POST", { name: a.name });
      for (const p of a.images.slice(count)) {
        const body = new FormData();
        body.append(
          "image",
          new Blob([data.get(p.epd.sha256)], { type: "application/gzip" }),
          p.filename,
        );
        body.append(
          "thumbnail",
          new Blob([data.get(p.jpeg.sha256)], { type: "image/jpeg" }),
          p.thumbnail,
        );
        await api("upload?album=" + enc(a.name), "POST", body);
        uploaded++;
      }
      if ((existing?.enabled ?? false) !== a.enabled)
        await api("albums/enabled?name=" + enc(a.name), "PUT", {
          enabled: a.enabled,
        });
    }
    await inspect(api, albums, true);
  }
  if (selected) {
    const matches = async () => {
      const epd = await api("current-epd", "GET", undefined, true);
      return epd?.equals(data.get(current.epd.sha256));
    };
    if (!(await matches())) {
      check(!verifyOnly, "Current panel mismatch.");
      await api("display", "POST", { filepath: selected });
      check(await matches(), "Selected panel readback failed.");
    }
  }
  return {
    albums: albums.length,
    pairs: albums.reduce((n, a) => n + a.images.length, 0),
    uploaded,
    currentVerified: !!selected,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await importLibrary(process.argv.slice(2))));
  } catch (error) {
    console.error(
      error instanceof ImportError
        ? error.message
        : "Import stopped. Check local files, network and arguments. " + usage,
    );
    process.exitCode = 1;
  }
}
