// Build the cloud copy from the frame's Spanish app and Vue editor. The original
// firmware sources and assets are inputs only. Prerequisite: build webapp once.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, relative } from "node:path";
import { build as bundle } from "../../webapp/node_modules/esbuild/lib/main.js";
import { build as vite } from "../../webapp/node_modules/vite/dist/node/index.js";
import vue from "../../webapp/node_modules/@vitejs/plugin-vue/dist/index.mjs";
import vuetify from "../../webapp/node_modules/vite-plugin-vuetify/dist/index.mjs";
import { adaptEditor } from "./editor.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (file, encoding = "utf8") => readFile(join(root, file), encoding);

// Stop on an unexpected source revision rather than silently bringing back
// hardware actions or language implying a physical refresh was confirmed.
export function patch(source, changes) {
  for (const [pattern, replacement] of changes) {
    const matches =
      typeof pattern === "string"
        ? source.split(pattern).length - 1
        : [...source.matchAll(new RegExp(pattern, "g"))].length;
    if (matches !== 1)
      throw Error("Expected one match for " + pattern + ", got " + matches);
    source = source.replace(pattern, () => replacement);
  }
  return source;
}

async function home() {
  const app = patch(await read("marco/app.js"), [
    [
      '"Abre el panel avanzado para identificarte."',
      '"Vuelve a abrir Mi marco para identificarte."',
    ],
    ['"Marco sin conexión"', '"Sin conexión a Mi marco"'],
    ['"Conectando con el marco…"', '"Abriendo Mi marco…"'],
    [
      "Foto en el marco, simulación de tinta electrónica",
      "Foto seleccionada, simulación de tinta electrónica",
    ],
    [
      /\$\("state"\)\.textContent = proof[\s\S]*?\$\("state"\)\.classList\.remove\("off"\);/,
      `
      const latest = await request("system-info");
      if (version !== currentVersion) return;
      info = latest;
      const state = info.cloud_state;
      $("state").textContent = !have ? "Sin foto seleccionada"
        : state === "downloaded" ? "Recibida por el marco"
        : state === "waiting" ? "Pendiente de sincronizar" : "Copia guardada";
      $("state").classList.toggle("off", state === "waiting");
      if (state === "waiting") {
        // Only while the user is waiting for this specific delivery. No
        // repeated pending-image downloads or unbounded background timer.
        let remaining = 12;
        async function confirm() {
          if (version !== currentVersion || document.hidden || !connected || !$("studio").hidden) return;
          const status = await request("system-info").catch(() => null);
          if (!status || version !== currentVersion) return;
          if (status.cloud_state !== "waiting") {
            if (!working && !loading && !sheet.open) current().catch(() => {});
          } else if (--remaining) retryCurrent = setTimeout(confirm, 6000);
        }
        retryCurrent = setTimeout(confirm, 3500);
      }`,
    ],
    [
      "La foto se muestra, pero la rotación sigue activa.",
      "La foto se ha seleccionado, pero la rotación sigue activa.",
    ],
    [
      /if \(ok\) note\(fixed \? "Foto fija en el marco\." : "Ya está en el marco\."\);/,
      'if (ok) note($("state").textContent);',
    ],
    [
      "Cambiando de foto… La pantalla parpadeará.",
      "Seleccionando la siguiente foto…",
    ],
    ['<button id="settingsAll">Todos los ajustes</button>', ""],
    [
      '<button id="updates">Actualizar Mi marco</button><a href="/original">Interfaz original en inglés</a>',
      '<form method="post" action="/logout"><button type="submit">Cerrar sesión</button></form>',
    ],
    [
      /  \$\("updates"\)\.onclick = .*\n  \$\("settingsAll"\)\.onclick = .*\n/,
      "",
    ],
    [" MB disponibles en el marco", " MB disponibles en la nube"],
    ["en el panel avanzado.", "en los ajustes."],
    [
      "El marco está tardando en responder. Comprueba el wifi.",
      "Las herramientas tardan en abrirse. Comprueba la conexión.",
    ],
    ["Mostrar la primera ahora", "Enviar la primera al marco"],
  ])
    .replaceAll(
      "Actualizando la pantalla… Puede tardar medio minuto.",
      "Enviando la foto…",
    )
    .replaceAll("Mostrar ahora", "Enviar al marco");
  const js = await bundle({
    stdin: {
      contents: app,
      resolveDir: join(root, "marco"),
      sourcefile: "app.js",
    },
    bundle: true,
    format: "iife",
    target: "safari16",
    write: false,
    minify: true,
    define: { Buffer: "undefined" },
    external: ["zlib"],
  });
  const html = patch(await read("marco/page.html"), [
    [
      "Comprueba que el iPhone y el marco estén en la misma red wifi.",
      "Comprueba la conexión a internet y vuelve a intentarlo.",
    ],
    ["Conectando con el marco…", "Abriendo Mi marco…"],
    ['alt="Foto en el marco"', 'alt="Foto seleccionada"'],
    ['id="state" class="off"', 'id="state" class="off" aria-live="polite"'],
    [
      "El marco guardará también una copia reducida sin recortar.",
      "Se guardará también una copia reducida sin recortar en la nube.",
    ],
    ["Guardar en el marco", "Guardar en álbum"],
    ["/*MARCO*/", js.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")],
  ]);
  const license = await read(
    "webapp/node_modules/@aitjcize/epaper-image-convert/LICENSE",
  );
  return html + "\n<!-- epaper-image-convert\n" + license + "\n-->";
}

export async function buildUI(destination = join(root, "cloud/public")) {
  const webapp = join(root, "webapp");
  const homePage = await home();
  // Vuetify resolves its package from cwd when the plugin is constructed.
  const cwd = process.cwd();
  let theme;
  try {
    process.chdir(webapp);
    theme = vuetify({
      autoImport: true,
      styles: { configFile: "src/styles/settings.scss" },
    });
  } finally {
    process.chdir(cwd);
  }
  const result = await vite({
    root: webapp,
    configFile: false,
    envFile: false,
    publicDir: false,
    plugins: [
      {
        name: "mi-marco-cloud",
        enforce: "pre",
        transform(code, id) {
          if (!id.includes("?"))
            return adaptEditor(relative(webapp, id), code, patch);
        },
      },
      vue(),
      theme,
    ],
    build: {
      write: false,
      emptyOutDir: false,
      rollupOptions: {
        input: { index: join(webapp, "src/main.js") },
        output: {
          entryFileNames: "assets/index.js",
          chunkFileNames: "assets/[name].js",
          assetFileNames: "assets/[name].[ext]",
        },
      },
    },
    logLevel: "error",
  });
  const shell = (await read("main/webapp/index.html"))
    .replace('lang="en"', 'lang="es"')
    .replace("ESP32 PhotoFrame", "Mi marco");
  const files = new Map([
    ["index.html", homePage],
    ["original.html", shell],
    ["apple-touch-icon.png", await read("marco/apple-touch-icon.png", null)],
    ["icon.svg", await read("main/webapp/icon.svg", null)],
  ]);
  for (const out of result.output) {
    files.set(out.fileName, out.type === "chunk" ? out.code : out.source);
  }
  for (const asset of ["/assets/index.js", "/assets/index.css"]) {
    if (!files.has(asset.slice(1)) || !shell.includes(asset))
      throw Error("Missing editor asset " + asset);
  }
  for (const [path, data] of files) {
    const target = join(destination, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  return files;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  console.log(
    "Mi marco · cloud/public:",
    [...(await buildUI()).keys()].join(", "),
  );
}
