// Album files are immutable during an edit. The firmware unlinks a matching
// basename before installing an upload, so always stage the edit as a new pair.
const stem = (name) => name.replace(/\.[^.]*$/, "").toLowerCase();

function newStem(files) {
  const used = new Set(files.map((item) => stem(item.filename)));
  for (let i = 0; i < 5; i++) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    if (!used.has(id)) return id;
  }
  throw Error("No se pudo reservar un nombre nuevo. Vuelve a abrir el álbum.");
}

async function request(path, options = {}, binary = false) {
  // Image GETs can otherwise return hour-old data straight from Safari's cache.
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.body instanceof FormData ? 100000 : 30000
  );
  try {
    const response = await fetch("/api/" + path, {
      ...options,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw Error();
    return binary ? await response.arrayBuffer() : await response.json();
  } catch {
    throw Error("No se pudo consultar el marco. Comprueba el wifi y vuelve a abrir el álbum.");
  } finally {
    clearTimeout(timer);
  }
}

async function matches(album, name, expected) {
  const data = await request("image?filepath=" + encodeURIComponent(album + "/" + name), {}, true);
  if (data.byteLength !== expected.size) return false;
  const bytes = new Uint8Array(await expected.arrayBuffer());
  return new Uint8Array(data).every((b, i) => b === bytes[i]);
}

function validName(value) {
  return (
    typeof value === "string" &&
    value.length &&
    !value.startsWith(".") &&
    !value.includes("..") &&
    !/[/\\\0]/.test(value)
  );
}

// The upload endpoint can report success when only the ink file moved.
export function uploadedPair(receipt, items, album, filename, jpeg) {
  return (
    receipt?.status === "success" &&
    typeof receipt.filepath === "string" &&
    receipt.filepath.endsWith("/" + album + "/" + filename) &&
    Array.isArray(items) &&
    items.some(
      (item) => item.album === album && item.filename === filename && item.thumbnail === jpeg
    )
  );
}

export async function saveEdit({
  album,
  filename,
  original,
  originalThumbnail,
  epd,
  thumbnail,
  replace,
}) {
  if (
    !validName(album) ||
    !validName(filename) ||
    !/\.(epdgz|png|bmp)$/i.test(filename) ||
    !epd?.size ||
    !thumbnail?.size ||
    (replace === true && !original?.size)
  )
    throw Error("Faltan datos de la foto. Vuelve a abrir el álbum.");

  const query = "?album=" + encodeURIComponent(album);
  const list = async () => {
    const items = await request("images" + query);
    if (
      !Array.isArray(items) ||
      items.some((item) => item?.album !== album || !validName(item.filename))
    )
      throw Error("No se pudo confirmar el álbum. Vuelve a abrirlo.");
    return items;
  };
  const initial = await list();
  if (!initial.some((item) => item.filename === filename))
    throw Error("La foto ya no está en este álbum. Vuelve a abrirlo.");

  const info = await request("system-info");
  const free = info.storage_total - info.storage_used;
  if (!Number.isFinite(free) || free < epd.size + thumbnail.size + 98304)
    throw Error(
      "Falta espacio para guardar la edición sin perder el original. Libera espacio en el marco."
    );

  const base = newStem(initial);
  const next = base + ".epdgz";
  const jpeg = base + ".jpg";
  // serve_image_handler has room for a 127-byte encoded query.
  if (("filepath=" + encodeURIComponent(album + "/" + next)).length > 127)
    throw Error("El nombre del álbum es demasiado largo para verificar la copia.");
  const savedPair = (items) =>
    items.some((item) => item.filename === next && item.thumbnail === jpeg);
  const body = new FormData();
  body.append("image", epd, next);
  body.append("thumbnail", thumbnail, jpeg);

  let files;
  try {
    const receipt = await request("upload" + query, { method: "POST", body });
    if (receipt.status !== "success" || !receipt.filepath?.endsWith("/" + album + "/" + next))
      throw Error();
    files = await list();
    // A successful HTTP response alone doesn't guarantee the thumbnail moved.
    if (
      !uploadedPair(receipt, files, album, next, jpeg) ||
      !(await matches(album, next, epd)) ||
      !(await matches(album, jpeg, thumbnail))
    )
      throw Error();
  } catch {
    throw Error(
      "No se pudo verificar la copia. No hemos borrado el original. Revisa el álbum antes de repetir."
    );
  }

  const copy = { filename: next, replaced: false };
  if (replace !== true) return copy;

  // Deletion also unlinks the JPG. Protect photos sharing its basename and
  // any edit made on another phone while this editor was open.
  const old = files.find((item) => item.filename === filename);
  try {
    if (
      !old ||
      files.some((item) => item !== old && stem(item.filename) === stem(filename)) ||
      (originalThumbnail &&
        (old.thumbnail?.toLowerCase() !== stem(filename) + ".jpg" ||
          !(await matches(album, old.thumbnail, originalThumbnail)))) ||
      !(await matches(album, filename, original))
    )
      throw Error();
  } catch {
    return {
      ...copy,
      warning:
        "Se guardó una copia. No se pudo comprobar el original para sustituirlo. Revisa el álbum.",
    };
  }

  // Never retry a destructive request on a lost response.
  try {
    const result = await request("delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filepath: album + "/" + filename }),
    });
    if (result.status !== "success") throw Error();
    const final = await list();
    if (!savedPair(final) || final.some((item) => item.filename === filename)) throw Error();
    return { filename: next, replaced: true };
  } catch {
    return {
      ...copy,
      warning: "Se guardó una copia, pero no se pudo confirmar la sustitución. Revisa el álbum.",
    };
  }
}
