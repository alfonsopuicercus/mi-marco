// Display simulation only. These are fitted sRGB values for the reflected
// inks on the family's 7.3-inch EE04 in daylight. Never feed them back into
// the processor: changing its quantizer would change the actual print.
export const INKS = [
  [48, 37, 46],
  [178, 192, 192],
  [216, 200, 82],
  [142, 69, 58],
  null,
  [43, 80, 148],
  [55, 80, 57],
];
const bytes = (800 * 480) / 2;

function paint(rgba, offset, ink) {
  const color = INKS[ink];
  if (!color) throw Error("Tinta desconocida");
  rgba[offset] = color[0];
  rgba[offset + 1] = color[1];
  rgba[offset + 2] = color[2];
  rgba[offset + 3] = 255;
}

export function unpackPanel(raw) {
  if (raw.length !== bytes) throw Error("Tamaño de imagen incorrecto");
  const rgba = new Uint8ClampedArray(bytes * 8);
  for (let i = 0; i < bytes; i++) {
    paint(rgba, 8 * i, raw[i] >> 4);
    paint(rgba, 8 * i + 4, raw[i] & 15);
  }
  return rgba;
}

// Prevent repeating one-pixel dither patterns from becoming broad stripes
// when a phone scales the proof. A small separable [1 4 1] / 6 filter keeps
// flat areas unchanged, with the original 800 x 480 grid. Display only.
export function softenInk(a, width = 800) {
  const stride = width * 4;
  const tmp = new Uint16Array(a.length);
  for (let offset = 0; offset < a.length; offset += stride) {
    const end = offset + stride;
    for (let i = offset; i < end; i++) {
      tmp[i] = a[i < offset + 4 ? i : i - 4] + 4 * a[i] + a[i >= end - 4 ? i : i + 4];
    }
  }
  for (let i = 0; i < a.length; i++) {
    a[i] =
      (tmp[i < stride ? i : i - stride] +
        4 * tmp[i] +
        tmp[i >= a.length - stride ? i : i + stride]) /
      36;
  }
  return a;
}

export async function panelCanvas(blob) {
  if (!blob || blob.size > bytes + 4096) throw Error("No hay datos del marco");
  const reader = blob.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const raw = new Uint8Array(bytes);
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (length + value.length > bytes) {
      await reader.cancel();
      throw Error("Imagen demasiado grande");
    }
    raw.set(value, length);
    length += value.length;
  }
  const pixels = unpackPanel(raw.subarray(0, length));
  const canvas = document.createElement("canvas");
  canvas.width = 800;
  canvas.height = 480;
  canvas.getContext("2d").putImageData(new ImageData(softenInk(pixels), 800, 480), 0, 0);
  return canvas;
}

// The editor already has the six digital RGB colors before packing.
// Mirror the encoder, keeping the display proof separate from its input.
export function proofImage(canvas) {
  const image = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  const a = image.data;
  const codes = [0, 5, 6, 1, 3, 1, 2, 1];
  for (let i = 0; i < a.length; i += 4) {
    const code = (a[i] >> 7) * 4 + (a[i + 1] >> 7) * 2 + (a[i + 2] >> 7);
    paint(a, i, codes[code]);
  }
  softenInk(a, canvas.width);
  return image;
}

// A WebKit canvas snapshot taken while the processor writes the same backing
// store can contain bands of dithered RGB. Render the source layout separately,
// so neither the comparison image nor the JPEG can include that working buffer.
export function cleanOriginal(processor, source, options) {
  const {
    displayWidth: w,
    displayHeight: h,
    scaleMode,
    backgroundColor = "white",
    zoom,
    panX,
    panY,
  } = options;
  if (scaleMode === "custom")
    return processor.resizeImageCustom(source, w, h, zoom, panX, panY, backgroundColor);
  if (scaleMode === "fit") return processor.resizeImageFit(source, w, h, backgroundColor);
  if (source.width === w && source.height === h) return source;
  return processor.resizeImageCover(source, w, h);
}
