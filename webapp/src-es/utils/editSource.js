// The .jpg moves and is deleted with its .epdgz. Keep the cropped thumbnail
// usable as a normal JPEG, with a compact editing master and a recipe in
// consecutive APP15 markers. All inputs are freshly rendered canvas JPEGs
// or a previously unpacked master. Never copy a phone's original file.
const jpeg = "image/jpeg";
const maxEdge = 1000;
const maxSource = 150 * 1024;
const maxThumb = 256 * 1024;
const maxRecipe = 8 * 1024;
const chunk = 60000; // leave room for the header in a 16-bit JPEG segment
const maxParts = Math.ceil((maxSource + maxRecipe + 2) / chunk);
const signature = [77, 65, 82, 67, 79, 1]; // MARCO, format version
const header = 4 + signature.length + 2; // marker, length, signature, index, count

export async function makeEditSource(canvas) {
  const edge = Math.max(canvas.width, canvas.height);
  if (!canvas.width || !canvas.height) throw Error("No hay foto para guardar.");
  const copy = document.createElement("canvas");
  try {
    for (const [limit, quality] of [
      [maxEdge, 0.84],
      [900, 0.74],
      [800, 0.62],
      [640, 0.5],
      [480, 0.45],
    ]) {
      const scale = Math.min(1, limit / edge);
      copy.width = Math.max(1, Math.round(canvas.width * scale));
      copy.height = Math.max(1, Math.round(canvas.height * scale));
      const ctx = copy.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, copy.width, copy.height);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
      const blob = await new Promise((resolve) => copy.toBlob(resolve, jpeg, quality));
      if (blob?.type === jpeg && blob.size && blob.size <= maxSource) return blob;
    }
    throw Error("No se ha podido preparar la copia editable.");
  } finally {
    copy.width = copy.height = 0;
  }
}

const word = (bytes, i) => (bytes[i] << 8) | bytes[i + 1];

function check(condition) {
  if (!condition) throw Error("La copia editable no es válida.");
}

// Walk marker lengths up to the start of scan. Never search for signatures in
// image data. JFIF requires APP0 immediately after SOI when it is present.
function inspect(bytes, parts = null) {
  check(word(bytes, 0) === 0xffd8 && word(bytes, bytes.length - 2) === 0xffd9);
  let insert = 2;
  let frame = false;
  let count = 0;
  for (let i = 2; i + 4 <= bytes.length; ) {
    const marker = word(bytes, i);
    const end = i + 2 + word(bytes, i + 2);
    check(bytes[i] === 255 && end > i + 4 && end <= bytes.length - 2);
    if (marker === 0xffe0 && i === 2) insert = end;
    if (marker === 0xffef) {
      check(parts && end > i + header && signature.every((v, j) => bytes[i + 4 + j] === v));
      const n = bytes[i + header - 1];
      check(n > 0 && n <= maxParts && (!count || count === n));
      count = n;
      check(bytes[i + header - 2] === parts.length && parts.length < count);
      parts.push(bytes.subarray(i + header, end));
    } else if (marker === 0xffc0 || marker === 0xffc2) {
      const w = word(bytes, i + 7);
      const h = word(bytes, i + 5);
      check(!frame && end >= i + 10 && w > 0 && h > 0 && w <= maxEdge && h <= maxEdge);
      frame = true;
    } else if (marker === 0xffda) {
      check(frame && (!parts || (count && parts.length === count)));
      return insert;
    }
    i = end;
  }
  check(false);
}

const object = (v) => v && typeof v === "object" && !Array.isArray(v);

export async function packEditable(thumb, source, recipe) {
  check(thumb?.size <= maxThumb && source?.size <= maxSource && object(recipe));
  const insert = inspect(new Uint8Array(await thumb.arrayBuffer()));
  const bytes = new Uint8Array(await source.arrayBuffer());
  inspect(bytes); // reject nested editing masters
  const json = new TextEncoder().encode(JSON.stringify(recipe));
  check(json.length <= maxRecipe);
  const payload = new Blob([Uint8Array.of(json.length >> 8, json.length), json, source]);
  const result = [thumb.slice(0, insert)];
  const count = Math.ceil(payload.size / chunk);
  for (let i = 0; i < count; i++) {
    const part = payload.slice(i * chunk, (i + 1) * chunk);
    const length = header - 2 + part.size;
    result.push(Uint8Array.of(255, 239, length >> 8, length, ...signature, i, count), part);
  }
  result.push(thumb.slice(insert));
  return new Blob(result, { type: jpeg });
}

export async function unpackEditable(thumb) {
  if (!thumb || thumb.size > maxThumb + maxSource + maxRecipe + 2 + maxParts * header) return null;
  try {
    const parts = [];
    inspect(new Uint8Array(await thumb.arrayBuffer()), parts);
    const payload = new Uint8Array(await new Blob(parts).arrayBuffer());
    const n = word(payload, 0);
    check(n && n <= maxRecipe && payload.length - n - 2 <= maxSource);
    const recipe = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(2, 2 + n))
    );
    check(object(recipe));
    const data = payload.subarray(2 + n);
    inspect(data);
    return { source: new Blob([data], { type: jpeg }), recipe };
  } catch {
    // Older frames stored just the thumbnail. It remains a useful fallback.
    return null;
  }
}
