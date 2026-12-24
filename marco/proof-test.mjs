import { createHash } from "node:crypto";
import { unpackPanel, softenInk } from "../webapp/src-es/utils/panelPreview.js";
export const expectedDigest = (raw) =>
  createHash("sha256")
    .update(softenInk(unpackPanel(raw)))
    .digest("hex");
export const canvasDigest = (locator) =>
  locator.evaluate(async (canvas) => {
    const ctx = canvas.getContext("2d");
    const buf = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", buf)),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
  });
