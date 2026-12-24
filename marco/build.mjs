import { build } from "../webapp/node_modules/esbuild/lib/main.js";
import fs from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const js = (
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: ["app.js"],
    bundle: true,
    format: "iife",
    target: "safari16",
    write: false,
    minify: true,
    define: { Buffer: "undefined" },
    external: ["zlib"],
  })
).outputFiles[0].text;
const lic = fs.readFileSync(
  "../webapp/node_modules/@aitjcize/epaper-image-convert/LICENSE",
  "utf8",
);
const out =
  fs
    .readFileSync("page.html", "utf8")
    .replace("/*MARCO*/", () => js.replace(/<\/script/gi, "<\\/script")) +
  "\n<!-- epaper-image-convert\n" +
  lic +
  "\n-->";
fs.writeFileSync("index.html", out);
console.log("Mi marco (gzip bytes)", gzipSync(out).length);
