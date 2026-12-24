import { afterEach, describe, expect, it, vi } from "vitest";
import { saveEdit, uploadedPair } from "../../src-es/utils/saveEdit.js";

const album = "Papá & mamá";
const filename = "antes.epdgz";
const original = new Blob(["old panel"]);
const originalThumbnail = new Blob(["old JPEG"]);
const epd = new Blob(["new panel"], { type: "application/gzip" });
const thumbnail = new Blob(["new JPEG"], { type: "image/jpeg" });
const edit = { album, filename, original, originalThumbnail, epd, thumbnail, replace: true };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The actual device stores two files and returns success even if moving
// the thumbnail failed. Keep the fixture independent of the save logic.
function frame({ before, afterUpload, refuseDelete, loseDeleteReply, free = 800000 } = {}) {
  const files = new Map([
    [filename, original],
    ["antes.jpg", originalThumbnail],
    ["other.png", new Blob(["different"])],
  ]);
  const events = [];
  let uploaded, deleted;
  const list = () =>
    [...files.keys()]
      .filter((name) => !name.endsWith(".jpg"))
      .map((name) => {
        const jpg = name.replace(/\.[^.]+$/, ".jpg");
        return { album, filename: name, thumbnail: files.has(jpg) ? jpg : undefined };
      });
  before?.(files);
  vi.stubGlobal("fetch", async (input, options) => {
    const { pathname, searchParams } = new URL(input, "http://frame.local");
    expect(options.cache).toBe("no-store");
    if (pathname === "/api/system-info")
      return Response.json({ storage_total: 9000000, storage_used: 9000000 - free });
    if (pathname === "/api/images") {
      expect(searchParams.get("album")).toBe(album);
      events.push("list");
      return Response.json(list());
    }
    if (pathname === "/api/image") {
      const path = searchParams.get("filepath");
      expect(path.startsWith(album + "/")).toBe(true);
      const name = path.slice(album.length + 1);
      events.push(name);
      return files.has(name) ? new Response(files.get(name)) : new Response(null, { status: 404 });
    }
    expect(options.method).toBe("POST");
    if (pathname === "/api/upload") {
      expect(searchParams.get("album")).toBe(album);
      events.push("upload");
      uploaded = options.body.get("image");
      const jpg = options.body.get("thumbnail");
      files.set(uploaded.name, uploaded);
      files.set(jpg.name, jpg);
      const receipt = {
        status: "success",
        filepath: "/storage/images/" + album + "/" + uploaded.name,
      };
      afterUpload?.(files, uploaded.name, jpg.name, receipt);
      return Response.json(receipt);
    }
    if (pathname === "/api/delete") {
      events.push("delete");
      deleted = JSON.parse(options.body).filepath;
      expect(deleted).toBe(album + "/" + filename);
      if (!refuseDelete) {
        files.delete(filename);
        files.delete("antes.jpg");
      }
      if (loseDeleteReply) throw new TypeError("disconnected");
      return Response.json({ status: "success" });
    }
    throw Error("Unexpected request " + pathname);
  });
  return {
    files,
    events,
    get deleted() {
      return deleted;
    },
  };
}

describe("saveEdit", () => {
  it("verifies the new bytes, then checks the old pair, deletes and reads back the album", async () => {
    const device = frame();
    const saved = await saveEdit(edit);
    expect(saved).toEqual({
      filename: expect.stringMatching(/^[a-z0-9]+\.epdgz$/),
      replaced: true,
    });
    expect(device.deleted).toBe(album + "/" + filename);
    expect(device.files.has(filename)).toBe(false);
    expect(device.files.has("other.png")).toBe(true);
    expect(device.events).toEqual([
      "list",
      "upload",
      "list",
      saved.filename,
      saved.filename.replace(".epdgz", ".jpg"),
      "antes.jpg",
      filename,
      "delete",
      "list",
    ]);
  });

  it.each([undefined, false, "true"])(
    "does not delete without explicit replacement (%s)",
    async (replace) => {
      const device = frame();
      const saved = await saveEdit({ ...edit, replace });
      expect(saved.replaced).toBe(false);
      expect(saved.warning).toBeUndefined();
      expect(device.files.has(saved.filename)).toBe(true);
      expect(device.events).not.toContain("delete");
    }
  );

  it("reserves shared thumbnail names, even on a case-insensitive card", async () => {
    vi.spyOn(crypto, "getRandomValues").mockImplementationOnce((a) => a.fill(0));
    const device = frame({ before: (files) => files.set("0000000000000000.png", original) });
    const saved = await saveEdit(edit);
    expect(saved.filename).not.toBe("0000000000000000.epdgz");
    expect(device.files.has("0000000000000000.jpg")).toBe(false);
  });

  it.each([
    ["no space", { free: 500 }],
    ["missing original", { before: (files) => files.delete(filename) }],
  ])("aborts before writing on %s", async (_, options) => {
    const device = frame(options);
    await expect(saveEdit(edit)).rejects.toThrow();
    expect(device.events).not.toContain("upload");
    expect(device.events).not.toContain("delete");
  });

  it.each([
    ["missing JPEG", (files, name, jpg) => files.delete(jpg)],
    ["wrong JPEG bytes", (files, name, jpg) => files.set(jpg, originalThumbnail)],
    ["wrong ink bytes", (files, name) => files.set(name, original)],
    [
      "wrong album",
      (files, name, jpg, receipt) => {
        receipt.filepath = "/storage/images/Other/" + name;
      },
    ],
    [
      "lost upload response",
      () => {
        throw Error("timeout");
      },
    ],
  ])("will not delete after %s", async (_, afterUpload) => {
    const device = frame({ afterUpload });
    await expect(saveEdit(edit)).rejects.toThrow(/álbum/);
    expect(device.events).toContain("upload");
    expect(device.events).not.toContain("delete");
  });

  it.each([filename, "antes.jpg"])("keeps a second phone's change to %s", async (name) => {
    const device = frame({ afterUpload: (files) => files.set(name, new Blob(["changed"])) });
    const saved = await saveEdit(edit);
    expect(saved.replaced).toBe(false);
    expect(saved.warning).toContain("copia");
    expect(device.events).not.toContain("delete");
  });

  it.each([{ refuseDelete: true }, { loseDeleteReply: true }])(
    "warns after an unconfirmed delete",
    async (opts) => {
      const device = frame(opts);
      const saved = await saveEdit(edit);
      expect(device.files.has(saved.filename)).toBe(true);
      expect(saved.replaced).toBe(false);
      expect(saved.warning).toContain("álbum");
      expect(device.events.filter((e) => e === "delete")).toHaveLength(1);
    }
  );

  it("preserves legacy photos with a shared thumbnail", async () => {
    const device = frame({ before: (files) => files.set("antes.bmp", original) });
    const saved = await saveEdit(edit);
    expect(saved.replaced).toBe(false);
    expect(saved.warning).toContain("copia");
    expect(device.events).not.toContain("delete");
    expect(device.files.has("antes.jpg")).toBe(true);
  });

  it("can edit a photo without a legacy thumbnail", async () => {
    const device = frame({ before: (files) => files.delete("antes.jpg") });
    const saved = await saveEdit({ ...edit, originalThumbnail: null });
    expect(saved.replaced).toBe(true);
    expect(device.files.has(saved.filename)).toBe(true);
  });

  it("rejects unsafe paths without a request", async () => {
    vi.stubGlobal("fetch", vi.fn());
    await expect(saveEdit({ ...edit, filename: "../other.epdgz" })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("checks new uploads against both the receipt and the matching album JPEG", () => {
  const receipt = { status: "success", filepath: "/flash/" + album + "/" + filename };
  const item = { album, filename, thumbnail: "antes.jpg" };
  const ok = (item, report = receipt) => uploadedPair(report, [item], album, filename, "antes.jpg");
  expect(ok(item)).toBe(true);
  expect(ok({ ...item, thumbnail: null })).toBe(false);
  expect(ok({ ...item, thumbnail: "otra.jpg" })).toBe(false);
  expect(ok({ ...item, album: "Otra" })).toBe(false);
  expect(ok(item, { ...receipt, filepath: "/flash/otra/" + filename })).toBe(false);
});
