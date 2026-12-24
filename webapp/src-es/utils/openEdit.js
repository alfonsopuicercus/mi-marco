import { panelCanvas } from "./panelPreview";
import { unpackEditable } from "./editSource";
import { readRecipe, makeQuickRecipe } from "./editRecipe";

// Files in older albums consist of panel data plus the already-framed JPEG.
// Prefer a clean source over a simulation of the six inks.
export async function openEdit({ album, filename, thumbnail }) {
  const valid = (s) => typeof s === "string" && s.length && !s.includes("..") && !/[/\\\0]/.test(s);
  if (!valid(album) || !valid(filename) || !/\.(epdgz|bmp|png)$/i.test(filename))
    throw Error("No se reconoce la foto del álbum.");
  const load = async (name) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(
        "/api/image?filepath=" + encodeURIComponent(album + "/" + name),
        {
          cache: "no-store",
          signal: controller.signal,
        }
      );
      if (!response.ok) throw Error();
      const blob = await response.blob();
      if (!blob.size) throw Error();
      return blob;
    } catch {
      throw Error("No se pudo leer la foto. Comprueba el wifi y vuelve a abrir el álbum.");
    } finally {
      clearTimeout(timeout);
    }
  };
  const original = await load(filename);
  const originalThumbnail = valid(thumbnail) ? await load(thumbnail) : null;
  const master = await unpackEditable(originalThumbnail);
  const recipe = readRecipe(master?.recipe);
  const inputs = { album, filename, original, originalThumbnail };
  const fit = makeQuickRecipe({ params: {}, mode: "fit" });
  if (master && recipe) {
    return {
      ...inputs,
      recipe,
      master: master.source,
      file: new File([master.source], "foto.jpg", { type: "image/jpeg" }),
      kind: "saved",
    };
  }
  if (!/\.epdgz$/i.test(filename)) {
    const type = /\.bmp$/i.test(filename) ? "image/bmp" : "image/png";
    return {
      ...inputs,
      recipe: fit,
      file: new File([original], filename, { type }),
      kind: "image",
    };
  }
  if (originalThumbnail) {
    return {
      ...inputs,
      recipe: fit,
      file: new File([originalThumbnail], "foto.jpg", { type: "image/jpeg" }),
      kind: "legacy",
    };
  }
  // With no JPEG, only the saved ink pixels are available.
  const canvas = await panelCanvas(original);
  const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!png) throw Error("No se pudo preparar la foto del marco.");
  return {
    ...inputs,
    recipe: fit,
    file: new File([png], "tinta.png", { type: "image/png" }),
    kind: "inks",
  };
}
