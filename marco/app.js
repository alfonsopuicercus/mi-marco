import {
  makeEditSource,
  packEditable,
} from "../webapp/src-es/utils/editSource.js";
import { makeQuickRecipe } from "../webapp/src-es/utils/editRecipe.js";
import {
  ELAPSED_MINUTES as durations,
  durationLabel,
  parseCron,
} from "../webapp/src-es/utils/cron.js";
import { panelCanvas } from "../webapp/src-es/utils/panelPreview.js";
import {
  processImage,
  createEPDGZ,
  generateThumbnail,
} from "../webapp/node_modules/@aitjcize/epaper-image-convert/src/processor.js";
import { SPECTRA6 } from "../webapp/node_modules/@aitjcize/epaper-image-convert/src/palettes.js";
import { uploadBaseName } from "../webapp/src/utils/uploadName.js";
const $ = (id) => document.getElementById(id);
const sheet = $("sheet"),
  grid = $("grid"),
  encode = encodeURIComponent;
const friendly = (name) =>
  name === "Default" ? "General" : name === "Downloads" ? "Descargas" : name;
let albums = [],
  cfg,
  info,
  selected = "",
  active = 0,
  toastTimer,
  working = false,
  photoUrl,
  connected = false;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function node(type, text, cls = "") {
  let e = document.createElement(type);
  e.textContent = text;
  e.className = cls;
  return e;
}
async function request(path, data, method, raw = false) {
  const opts = {
    cache: "no-store",
    method: method ?? (data === undefined ? "GET" : "POST"),
  };
  if (data instanceof FormData) opts.body = data;
  else if (data !== undefined) {
    opts.body = JSON.stringify(data);
    opts.headers = { "Content-Type": "application/json" };
  }
  const ctrl = new AbortController();
  opts.signal = ctrl.signal;
  const timer = setTimeout(
    () => ctrl.abort(),
    path === "display" || path === "rotate" || path.startsWith("upload")
      ? 100000
      : 16000,
  );
  try {
    const response = await fetch("/api/" + path, opts);
    if (raw && response.status === 404) return null;
    if (raw && response.status === 503)
      throw Object.assign(Error("El marco se está actualizando."), {
        busy: true,
      });
    if (!response.ok)
      throw new Error(
        response.status === 503
          ? "El marco está ocupado. Espera a que termine."
          : response.status === 401
            ? "Abre el panel avanzado para identificarte."
            : "No se completó el cambio. Comprueba el marco y vuelve a intentarlo.",
      );
    return raw ? await response.blob() : await response.json();
  } catch (error) {
    if (error instanceof TypeError || error.name === "AbortError")
      throw Error(
        "Se ha perdido la conexión. Comprueba el wifi y vuelve a abrir el marco.",
      );
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
function note(msg) {
  clearTimeout(toastTimer);
  $("toast").hidden = false;
  $("toast").textContent = msg;
  toastTimer = setTimeout(() => ($("toast").hidden = true), 4100);
}
function fail(msg) {
  if (sheet.open) {
    $("problem").textContent = msg;
    $("problem").hidden = false;
  } else note(msg);
}
function close() {
  if (!working) {
    sheet.close();
    $("body").replaceChildren();
  }
}
function show(title, html) {
  $("title").textContent = title;
  $("body").innerHTML = html;
  $("problem").hidden = true;
  $("toast").hidden = true;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
document.querySelector(".close").onclick = close;
sheet.addEventListener("cancel", (e) => {
  e.preventDefault();
  close();
});
function status(text) {
  $("wait").textContent = text;
}
async function task(label, fn) {
  if (working) return;
  working = true;
  $("problem").hidden = true;
  $("toast").hidden = true;
  const modal = sheet.open;
  (modal ? sheet : document.body).append($("wait"));
  status(label);
  $("wait").hidden = false;
  $("main").inert = true;
  $("body").inert = true;
  document.querySelector(".close").disabled = true;
  let ok = false;
  try {
    await fn();
    ok = true;
  } catch (e) {
    fail(e.message);
  } finally {
    working = false;
    $("main").inert = false;
    $("body").inert = false;
    document.querySelector(".close").disabled = false;
    $("wait").hidden = true;
    document.body.append($("wait"));
  }
  if (ok && modal) close();
  return ok;
}
function currentTime() {
  const c = cfg?.rotate_schedules;
  if (c?.length !== 1 || c[0].source !== "storage" || c[0].cron?.length !== 1)
    return null;
  const parts = c[0].cron[0].match(/^(\d+) (\d+) \*$/);
  if (parts) return parts[2].padStart(2, "0") + ":" + parts[1].padStart(2, "0");
  return null;
}
function elapsed() {
  const schedules = cfg?.rotate_schedules;
  const s = schedules?.[0];
  if (schedules?.length !== 1 || s.source !== "storage" || s.cron?.length !== 1)
    return null;
  const rule = parseCron(s.cron[0]);
  return rule?.elapsedMinutes
    ? { minutes: rule.elapsedMinutes, anchor: rule.anchor }
    : null;
}
let nextCheck,
  retryCurrent,
  currentVersion = 0;
function when() {
  const interval = elapsed();
  $("when").textContent = !cfg.auto_rotate
    ? "Foto fija"
    : interval
      ? "Cada " + durationLabel(interval.minutes)
      : currentTime()
        ? "Cada día a las " + currentTime()
        : "Rotación programada";
  clearTimeout(nextCheck);
  // The frame rotates autonomously. Update an open page after its next refresh.
  if (cfg.auto_rotate && interval) {
    const ms = interval.minutes * 60000,
      start = interval.anchor * 1000;
    const due =
      start + Math.max(1, Math.floor((Date.now() - start) / ms) + 1) * ms;
    nextCheck = setTimeout(
      () => {
        when();
        if (
          !document.hidden &&
          connected &&
          !working &&
          !loading &&
          $("studio").hidden
        )
          current().catch(() => {});
      },
      Math.min(86400000, due - Date.now() + 26000),
    );
  }
}
async function current() {
  const version = ++currentVersion;
  clearTimeout(retryCurrent);
  let proof = null;
  try {
    if (window.DecompressionStream)
      proof = await panelCanvas(
        await request("current-epd", undefined, "GET", true),
      );
  } catch (e) {
    if (version !== currentVersion) return;
    if (e.busy) {
      $("state").textContent = "Actualizando…";
      $("state").classList.remove("off");
      retryCurrent = setTimeout(() => {
        if (!document.hidden && $("studio").hidden) current().catch(() => {});
      }, 3200);
      return;
    }
  }
  const blob = proof
    ? null
    : await request("current_image?t=" + Date.now(), undefined, "GET", true);
  if (version !== currentVersion) return;
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  const have = !!proof || !!blob?.type.startsWith("image/");
  const element = proof || new Image();
  if (proof) {
    element.setAttribute("role", "img");
    element.setAttribute(
      "aria-label",
      "Foto en el marco, simulación de tinta electrónica",
    );
  } else if (have) {
    photoUrl = URL.createObjectURL(blob);
    element.alt = "Miniatura de la foto";
    element.src = photoUrl;
  }
  element.hidden = !have;
  element.id = "current";
  $("current").replaceWith(element);
  $("intro").textContent = blob
    ? "Vista previa no disponible"
    : "Elige una foto para mostrar";
  $("state").textContent = proof
    ? "En el marco"
    : have
      ? "Miniatura"
      : "Marco conectado";
  $("state").classList.remove("off");
}

// Fetch only visible album pictures, one at a time for the ESP32. Keep
// only small tiles after decoding. A tap can share an in-flight request.
const delayed = new Map();
let decoding = false;
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const button = entry.target;
      if (entry.isIntersecting && button.isConnected)
        delayed.set(button, button.showInk);
      else delayed.delete(button);
    }
    fillTiles();
  },
  { rootMargin: "80px" },
);
async function fillTiles() {
  if (decoding) return;
  decoding = true;
  try {
    while (delayed.size) {
      const [button, loadTile] = delayed.entries().next().value;
      delayed.delete(button);
      observer.unobserve(button);
      if (button.isConnected) await loadTile();
    }
  } finally {
    decoding = false;
  }
}
function tile(item, i) {
  const button = node("button", "", "tile");
  const label = "Foto " + (i + 1) + " de " + friendly(item.album);
  button.setAttribute("aria-label", label);
  const url = (file) => "image?filepath=" + encode(item.album + "/" + file);
  const supports =
    window.DecompressionStream && /\.epdgz$/i.test(item.filename);
  const thumbnail = item.thumbnail ? "/api/" + url(item.thumbnail) : "";
  let inflight;
  const proof = async () => {
    if (!supports) return null;
    if (!inflight)
      inflight = request(url(item.filename), undefined, "GET", true)
        .then((blob) => panelCanvas(blob))
        .catch(() => null);
    return inflight;
  };
  button.showInk = async () => {
    const full = await proof();
    if (!button.isConnected) return;
    if (full) {
      const small = document.createElement("canvas");
      small.width = 320;
      small.height = 192;
      const ctx = small.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(full, 0, 0, 320, 192);
      button.replaceChildren(small);
    } else if (thumbnail) {
      const im = new Image();
      im.alt = label;
      im.src = thumbnail;
      button.replaceChildren(im);
    } else button.textContent = "Sin miniatura";
    // Large albums shouldn't retain every full-size Safari canvas.
    inflight = null;
  };
  button.onclick = () => choose(item, thumbnail, proof);
  grid.append(button);
  observer.observe(button);
}
async function list() {
  albums = await request("albums");
  const rank = (x) =>
    x.name === "Familia"
      ? -2
      : x.name === "Viajes"
        ? -1
        : x.name === "Default"
          ? 1
          : 0;
  albums.sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "es"),
  );
  if (!albums.some((x) => x.name === selected))
    selected = albums[0]?.name || "Default";
  tabs();
}
function tabs() {
  $("tabs").replaceChildren();
  for (const a of albums) {
    const b = node("button", friendly(a.name));
    b.setAttribute("aria-pressed", String(selected === a.name));
    b.onclick = () => load(a.name).catch((e) => fail(e.message));
    $("tabs").append(b);
  }
}
async function load(name, latest, firstOpen = false) {
  selected = name;
  const token = ++active;
  observer.disconnect();
  delayed.clear();
  for (const [i, t] of [...$("tabs").children].entries()) {
    const on = albums[i]?.name === name;
    t.setAttribute("aria-pressed", String(on));
    if (on) {
      const bar = $("tabs");
      if (
        t.offsetLeft - bar.offsetLeft < bar.scrollLeft ||
        t.offsetLeft - bar.offsetLeft + t.offsetWidth >
          bar.scrollLeft + bar.clientWidth
      )
        bar.scrollLeft = t.offsetLeft - bar.offsetLeft;
    }
  }
  grid.replaceChildren(node("div", "Cargando fotos…", "empty"));
  const files = await request("images?album=" + encode(name));
  if (token !== active) return;
  if (firstOpen && !files.length) {
    // If the family has only used the stock uploader, open their existing photos.
    const general = albums.find((a) => a.name === "Default");
    if (
      general &&
      name !== general.name &&
      (await request("images?album=Default")).length &&
      token === active
    )
      return load(general.name);
  }
  renderFiles(name, files, latest);
}
function renderFiles(name, files, latest) {
  grid.replaceChildren();
  if (!files.length) {
    const empty = node("div", "", "empty");
    empty.append(
      node("strong", "Este álbum está vacío."),
      node("span", "Pulsa «Añadir fotos» para empezar."),
    );
    grid.append(empty);
    return;
  }
  if (latest)
    files.sort(
      (a, b) => Number(b.filename === latest) - Number(a.filename === latest),
    );
  for (const [i, file] of files.entries()) tile({ ...file, album: name }, i);
}
function online(ok) {
  connected = ok;
  $("offline").hidden = ok;
  for (const id of ["add", "new", "gear", "next", "schedule", "edit", "manage"])
    $(id).disabled = !ok;
  if (!ok) {
    $("state").classList.add("off");
    $("state").textContent = "Sin conexión";
    $("intro").textContent = "Marco sin conexión";
  }
}
let loading = false;
async function init() {
  if (loading || working || sheet.open || !$("studio").hidden) return;
  loading = true;
  const first = !selected;
  if (!connected) {
    online(false);
    $("offline").hidden = true;
    $("state").textContent = "Conectando";
    $("intro").textContent = "Conectando con el marco…";
  }
  try {
    info = await request("system-info");
    cfg = await request("config");
    if (cfg.wifi_mode === "hotspot")
      await request("time", { timestamp: Math.floor(Date.now() / 1000) });
    await list();
    when();
    await current();
    await load(selected, null, first);
    online(true);
  } catch {
    online(false);
  } finally {
    loading = false;
  }
}
$("retry").onclick = init;
function choose(item, url, proof) {
  show(
    "Tu foto",
    `<img id="large" class="preview" alt="Vista previa">
    <div id="photoActions">
      <button class="primary" id="display">Mostrar ahora</button>
      <button class="secondary" id="editSaved">Editar foto</button>
      <button class="secondary" id="pin">Dejar como foto fija</button>
      <p>Una foto fija pausa los cambios automáticos. Puedes reanudarlos en Ajustes.</p>
      <button id="removePhoto"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/></svg>Eliminar del álbum</button>
    </div>
    <div id="removeActions" hidden>
      <p id="removeMessage"></p>
      <p>Si está en pantalla, seguirá ahí hasta que cambies de foto.</p>
      <button class="primary" id="confirmRemove" aria-describedby="removeMessage">Eliminar foto</button>
      <button class="secondary" id="cancelRemove">Cancelar</button>
    </div>`,
  );
  const large = $("large");
  large.alt = "Preparando la vista previa…";
  proof().then((canvas) => {
    if (!large.isConnected) return;
    if (canvas) {
      canvas.id = "large";
      canvas.className = "preview";
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "Simulación de tinta electrónica");
      large.replaceWith(canvas);
    } else if (url) {
      large.src = url;
      large.alt = "Miniatura";
      large.after(node("p", "Miniatura sin simulación de tinta."));
    } else large.replaceWith(node("p", item.filename, "missingPreview"));
  });
  const send = async (fixed) => {
    const ok = await task(
      "Actualizando la pantalla… Puede tardar medio minuto.",
      async () => {
        await request("display", {
          filepath: item.album + "/" + item.filename,
        });
        if (fixed) {
          await request("config", { auto_rotate: false });
          cfg = await request("config");
          when();
          if (cfg.auto_rotate)
            throw Error("La foto se muestra, pero la rotación sigue activa.");
        }
        await current();
      },
    );
    if (ok) note(fixed ? "Foto fija en el marco." : "Ya está en el marco.");
  };
  $("display").onclick = () => send(false);
  $("editSaved").onclick = () => openStudio("editar", null, false, item);
  $("pin").onclick = () => send(true);
  $("removeMessage").textContent =
    "Se borrará solo de «" +
    friendly(item.album) +
    "». El original del móvil y las copias de otros álbumes se conservan.";
  const confirm = (removing) => {
    $("title").textContent = removing ? "¿Eliminar foto?" : "Tu foto";
    $("problem").hidden = true;
    $("photoActions").hidden = removing;
    $("removeActions").hidden = !removing;
    $(removing ? "cancelRemove" : "removePhoto").focus();
    sheet.scrollTop = 0;
  };
  $("removePhoto").onclick = () => confirm(true);
  $("cancelRemove").onclick = () => confirm(false);
  $("confirmRemove").onclick = () => removePhoto(item);
}
async function removePhoto({ album, filename }) {
  const label = "«" + friendly(album) + "»";
  let message = "Foto eliminada de " + label + ".";
  const ok = await task("Eliminando foto…", async () => {
    const path = "images?album=" + encode(album);
    const includesPhoto = (files) => files.some((f) => f.filename === filename);
    // A second phone can move or delete a photo while this sheet is open.
    // Only the original album and filename identify the selected copy.
    let files = await request(path);
    if (includesPhoto(files)) {
      await request("delete", { filepath: album + "/" + filename });
      // Do not invite another deletion if the reply arrives but readback fails.
      $("confirmRemove").disabled = true;
      $("cancelRemove").textContent = "Cerrar";
      $("cancelRemove").onclick = close;
      try {
        files = await request(path);
      } catch {
        grid.replaceChildren(node("p", "Vuelve a abrir el álbum.", "empty"));
        throw Error("No se pudo comprobar el cambio. Vuelve a abrir el álbum.");
      }
      if (includesPhoto(files))
        throw Error(
          "La foto sigue en el álbum. Vuelve a abrirlo para intentarlo de nuevo.",
        );
    } else message = "La foto ya no está en " + label + ".";
    observer.disconnect();
    delayed.clear();
    renderFiles(album, files);
    // Deleting a displayed file removes its preview, not the physical pixels.
    // Never force a display refresh or change the rotation schedule here.
    await current().catch(() => {});
    info = await request("system-info").catch(() => info);
  });
  if (ok) note(message);
}
$("next").onclick = async () => {
  await task("Buscando la siguiente foto…", async () => {
    if (!albums.some((a) => a.enabled))
      throw Error("Elige al menos un álbum en Ajustes.");
    const s = cfg.rotate_schedules;
    if (s?.some((r) => r.source !== "storage"))
      throw Error("Revisa la fuente en el panel avanzado.");
    let found = false;
    for (const a of albums.filter((x) => x.enabled))
      if ((await request("images?album=" + encode(a.name))).length) {
        found = true;
        break;
      }
    if (!found)
      throw Error("Añade fotos a los álbumes seleccionados para la rotación.");
    status("Cambiando de foto… La pantalla parpadeará.");
    await request("rotate", {});
    await current();
  });
};
$("new").onclick = () => {
  show(
    "Nuevo álbum",
    '<form id="create"><label for="name">Nombre del álbum</label><input id="name" type="text" placeholder="Vacaciones" maxlength="36" required autocomplete="off"><label class="tick"><input id="include" type="checkbox" checked> Incluir en la rotación</label><button class="primary">Crear álbum</button></form>',
  );
  $("name").focus();
  $("create").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("name").value.trim().normalize("NFC"),
      enabled = $("include").checked;
    if (
      !name ||
      name.startsWith(".") ||
      name.includes("..") ||
      /[\\/]/.test(name) ||
      encode(name).length > 82
    )
      return fail("Elige un nombre más corto y sin barras.");
    if (
      albums.some((a) =>
        [a.name, friendly(a.name)].some(
          (v) => v.toLowerCase() === name.toLowerCase(),
        ),
      )
    )
      return fail("Ya hay un álbum con ese nombre.");
    const ok = await task("Creando álbum…", async () => {
      await request("albums", { name });
      await request("albums/enabled?name=" + encode(name), { enabled }, "PUT");
      await list();
      if (!albums.some((x) => x.name === name && x.enabled === enabled))
        throw Error("No se pudo confirmar el álbum.");
      await load(name);
    });
    if (ok) note("Álbum creado.");
  };
};
function settings() {
  const prior = elapsed(),
    custom = !currentTime() && !prior && !!cfg.rotate_schedules?.length;
  show(
    "Ajustes",
    '<form id="prefs"><label class="tick"><input type="checkbox" id="auto"> Cambiar de foto automáticamente</label><div id="clock"><label for="frequency">Frecuencia</label><select id="frequency"><option value="day">Cada día a una hora</option><option value="interval">Cada cierto tiempo</option></select><div id="byDay"><label for="at">Hora en Madrid</label><input id="at" type="time" required></div><div id="byInterval" hidden><label for="minutes">Cambiar cada</label><select id="minutes"></select><p id="cadence"></p></div><label class="tick" id="randomOrder"><input id="shuffle" type="checkbox"> Orden aleatorio</label></div><div class="divide"><h3>Álbumes del marco</h3><p>Elige las fotos que irán apareciendo.</p></div><div id="choices"></div><p id="custom"></p><button class="primary">Guardar cambios</button></form><div class="divide"><p id="free"></p><div id="customTools"><button id="settingsAll">Todos los ajustes</button><button id="colors">Color y procesamiento</button><button id="updates">Actualizar Mi marco</button><a href="/original">Interfaz original en inglés</a></div></div>',
  );
  $("updates").onclick = () => openStudio("actualizar");
  $("settingsAll").onclick = () => openStudio("ajustes");
  $("colors").onclick = () => openStudio("ajustes", null, true);
  $("auto").checked = cfg.auto_rotate;
  $("at").value = currentTime() || "09:00";
  $("shuffle").checked = cfg.rotate_schedules?.[0]?.order !== "sequential";
  if (custom)
    $("frequency").add(new Option("Mantener horario avanzado", "keep"));
  $("frequency").value = custom ? "keep" : prior ? "interval" : "day";
  for (const n of durations)
    $("minutes").add(new Option(durationLabel(n), String(n)));
  $("minutes").value = String(prior?.minutes ?? 60);
  $("auto").onchange =
    $("frequency").onchange =
    $("minutes").onchange =
      () => {
        const auto = $("auto").checked,
          mode = $("frequency").value;
        $("clock").hidden = !auto;
        $("byDay").hidden = $("at").disabled = !auto || mode !== "day";
        $("byInterval").hidden = $("minutes").disabled =
          !auto || mode !== "interval";
        $("randomOrder").hidden = mode === "keep";
        $("cadence").textContent =
          +$("minutes").value < 30
            ? "La pantalla parpadea en cada cambio. Reserva los intervalos cortos para pruebas."
            : "El marco cambia de foto aunque cierres Safari.";
        $("custom").textContent =
          custom && auto && mode !== "keep"
            ? "Se sustituirá el horario avanzado al guardar."
            : "";
      };
  $("auto").onchange();
  for (const a of albums) {
    let l = node("label", "", "tick"),
      tick = document.createElement("input");
    tick.type = "checkbox";
    tick.checked = a.enabled;
    tick.value = a.name;
    l.append(tick, document.createTextNode(friendly(a.name)));
    $("choices").append(l);
  }
  $("free").textContent =
    ((info.storage_total - info.storage_used) / 1048576)
      .toFixed(1)
      .replace(".", ",") + " MB disponibles en el marco";
  $("prefs").onsubmit = async (e) => {
    e.preventDefault();
    const chosen = [...$("choices").querySelectorAll("input:checked")].map(
      (e) => e.value,
    );
    const auto = $("auto").checked,
      [h, m] = $("at").value.split(":").map(Number),
      order = $("shuffle").checked ? "random" : "sequential",
      at = $("at").value,
      mode = $("frequency").value,
      minutes = +$("minutes").value;
    if (auto && !chosen.length && mode !== "keep")
      return fail("Elige al menos un álbum para la rotación.");
    const ok = await task("Guardando ajustes…", async () => {
      let rule = m + " " + h + " *";
      if (auto && mode === "interval") {
        if (!durations.includes(minutes)) throw Error("Elige el intervalo.");
        const keep = cfg.auto_rotate && prior?.minutes === minutes;
        const anchor = keep ? prior.anchor : (await request("time")).timestamp;
        if (
          !Number.isSafeInteger(anchor) ||
          anchor < 1577836800 ||
          anchor > 9999999999
        )
          throw Error("Sincroniza la hora del marco antes de guardar.");
        rule = "@every " + minutes + " " + anchor;
      }
      for (const a of albums)
        if (a.enabled !== chosen.includes(a.name))
          await request(
            "albums/enabled?name=" + encode(a.name),
            { enabled: chosen.includes(a.name) },
            "PUT",
          );
      const config = { auto_rotate: auto };
      if (auto && mode !== "keep")
        Object.assign(config, {
          ...(mode === "day" ? { timezone: "CET-1CEST,M3.5.0,M10.5.0/3" } : {}),
          rotate_schedules: [
            {
              id: custom ? "" : cfg.rotate_schedules?.[0]?.id || "",
              cron: [rule],
              source: "storage",
              order,
            },
          ],
        });
      await request("config", config);
      cfg = await request("config");
      await list();
      when();
      if (
        cfg.auto_rotate !== auto ||
        (auto && mode === "day" && currentTime() !== at) ||
        (auto &&
          mode === "interval" &&
          (elapsed()?.minutes !== minutes ||
            cfg.rotate_schedules[0].cron[0] !== rule)) ||
        (auto && mode !== "keep" && cfg.rotate_schedules[0]?.order !== order) ||
        albums.some((a) => a.enabled !== chosen.includes(a.name))
      )
        throw Error(
          "No se han confirmado todos los cambios. Revisa los ajustes.",
        );
    });
    if (ok) note("Ajustes guardados.");
  };
}
$("gear").onclick = $("schedule").onclick = settings;
async function draw(file, canvas, mode, bias) {
  const url = URL.createObjectURL(file),
    img = new Image();
  try {
    img.src = url;
    await img.decode();
    const w = img.naturalWidth,
      h = img.naturalHeight;
    const scale = (mode === "cover" ? Math.max : Math.min)(800 / w, 480 / h);
    const x = 800 - w * scale,
      y = 480 - h * scale;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 800, 480);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      img,
      x * (x < 0 ? bias : 0.5),
      y * (y < 0 ? bias : 0.5),
      w * scale,
      h * scale,
    );
  } catch {
    throw Error(
      "No se pudo leer la foto. Prueba con una copia en formato JPEG.",
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function preparePhoto(file, mode, bias, processing) {
  const c = document.createElement("canvas");
  c.width = 800;
  c.height = 480;
  await draw(file, c, mode, bias);
  const { canvas } = processImage(c, {
    displayWidth: 800,
    displayHeight: 480,
    ...processing,
    orientation: "landscape",
    usePerceivedOutput: false,
  });
  const epd = await createEPDGZ(canvas, { grayscale: false });
  const thumb = await new Promise((r) =>
    generateThumbnail(c, 400).toBlob(r, "image/jpeg", 0.85),
  );
  if (!thumb) throw Error("No se ha podido crear la miniatura.");
  return { epd, thumb };
}
// Do this once per file at save time. The preview cache only holds the
// reviewed panel bytes and a small visible JPEG, even during long batches.
async function editableThumbnail(photo, thumb, params) {
  const img = new Image();
  const url = URL.createObjectURL(photo.file);
  try {
    img.src = url;
    await img.decode();
    const source = await makeEditSource(img);
    const recipe = makeQuickRecipe({
      params,
      mode: photo.mode,
      offset: photo.offset / 100,
      sourceWidth: img.naturalWidth,
      sourceHeight: img.naturalHeight,
    });
    return packEditable(thumb, source, recipe);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function sendPhoto(file, album, { epd, thumb }) {
  info = await request("system-info");
  if (
    info.storage_total - info.storage_used <
    epd.byteLength + thumb.size + 98304
  )
    throw Error(
      "Falta espacio. Prueba a desmarcar «Conservar foto editable» o libera espacio en el álbum.",
    );
  const stem = uploadBaseName(file.name, Date.now()),
    filename = stem + ".epdgz";
  const data = new FormData();
  data.append("image", new Blob([epd], { type: "application/gzip" }), filename);
  data.append("thumbnail", thumb, stem + ".jpg");
  const result = await request("upload?album=" + encode(album), data);
  if (!result.filepath?.endsWith("/" + album + "/" + filename))
    throw Error("No se pudo confirmar la copia. Revisa el álbum.");
  return filename;
}
$("add").onclick = () => {
  if (!window.CompressionStream || !window.DecompressionStream)
    return fail("Actualiza Safari para poder guardar fotos en el marco.");
  $("picker").click();
};
$("picker").onchange = () => {
  const files = [...$("picker").files];
  $("picker").value = "";
  if (!files.length) return;
  const many = files.length > 1;
  // Each image owns its crop and proof. Keep only the compressed bytes and
  // thumbnail after review, never a set of full-resolution iPhone canvases.
  const photos = files.map((file) => ({
    file,
    mode: "fit",
    offset: 50,
    approved: false,
    proof: null,
  }));
  let index = 0,
    version = 0,
    processing;
  const title = () =>
    many ? "Foto " + (index + 1) + " de " + files.length : "Añadir foto";
  show(title(), $("photoForm").innerHTML);
  const preview = $("sample"),
    crop = $("crop"),
    offset = $("offset"),
    save = $("savePhotos"),
    apply = $("applyAll"),
    prev = $("prevPhoto"),
    next = $("nextPhoto"),
    form = $("upload");
  apply.hidden = $("batchNav").hidden = !many;
  if (!many) {
    const editor = node("button", "Editar luz, color y recorte", "edit-btn");
    editor.id = "editFile";
    editor.type = "button";
    editor.onclick = () => {
      selected = $("destination").value;
      openStudio("editar", files[0]);
    };
    preview.after(editor);
  }
  $("now").checked = $("current").hidden;
  $("prompt").textContent = many ? "Mostrar la primera ahora" : "Mostrar ahora";
  if (many) save.textContent = "Guardar las " + files.length + " fotos";
  for (const a of albums)
    $("destination").add(
      new Option(friendly(a.name), a.name, false, a.name === selected),
    );
  const settingsForPreview = async () => {
    const params = await request("settings/processing");
    const perceived = await request("settings/palette");
    return { params, palette: { ...SPECTRA6, perceived } };
  };
  const allApproved = () => photos.every((photo) => photo.approved);
  function controls(ready) {
    const complete = allApproved();
    prev.disabled = !ready || index === 0;
    next.hidden = index === photos.length - 1;
    apply.disabled = next.disabled = !ready;
    next.classList.toggle("reviewed", complete);
    $("batchSave").hidden = many && !complete;
    save.disabled = !ready || !complete;
    $("first").textContent = !ready
      ? "Preparando vista previa…"
      : many
        ? "Cada foto conserva su propio encuadre."
        : "Simulación de tinta electrónica. El color varía con la luz.";
  }
  const prepare = async (photo) =>
    preparePhoto(photo.file, photo.mode, photo.offset / 100, await processing);
  async function redraw() {
    const id = ++version,
      photo = photos[index];
    $("position").hidden = photo.mode !== "cover";
    controls(false);
    try {
      processing ??= settingsForPreview().catch((e) => {
        processing = undefined;
        throw e;
      });
      const result = photo.proof ?? (await prepare(photo));
      const canvas = await panelCanvas(new Blob([result.epd]));
      if (id === version && preview.isConnected) {
        preview.getContext("2d").drawImage(canvas, 0, 0);
        photo.proof = result;
        photo.approved = true;
        $("problem").hidden = true;
        controls(true);
      }
    } catch (e) {
      if (id === version && preview.isConnected) {
        prev.disabled = index === 0;
        $("first").textContent = "Vista previa no disponible";
        fail(e.message);
      }
    }
  }
  crop.onchange = offset.onchange = () => {
    const photo = photos[index];
    photo.mode = crop.value;
    photo.offset = +offset.value;
    photo.proof = null;
    photo.approved = false;
    redraw();
  };
  function visit(i) {
    index = i;
    const photo = photos[i];
    $("title").textContent = title();
    preview.setAttribute("aria-label", title() + " en tinta electrónica");
    preview.getContext("2d").clearRect(0, 0, preview.width, preview.height);
    crop.value = photo.mode;
    offset.value = photo.offset;
    sheet.scrollTop = 0;
    redraw();
  }
  prev.onclick = () => visit(index - 1);
  next.onclick = () => visit(index + 1);
  apply.onclick = () => {
    $("copyTitle").textContent =
      "¿Usar este encuadre en las " + files.length + " fotos?";
    $("copyPrompt").hidden = false;
    $("first").hidden = form.hidden = true;
    $("keepSeparate").focus();
    sheet.scrollTop = 0;
  };
  function resume() {
    $("copyPrompt").hidden = true;
    $("first").hidden = form.hidden = false;
    apply.focus();
  }
  $("keepSeparate").onclick = resume;
  $("confirmApply").onclick = () => {
    // Snapshot once. Subsequent changes still affect just the visible photo.
    const { mode, offset } = photos[index];
    for (const photo of photos) {
      if (photo.mode !== mode || photo.offset !== offset) photo.proof = null;
      Object.assign(photo, { mode, offset, approved: true });
    }
    resume();
    controls(true);
    $("first").textContent = "Encuadre copiado. Puedes ajustar cada foto.";
  };
  visit(0);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form.hidden || save.disabled || !allApproved()) return;
    const album = $("destination").value,
      now = $("now").checked,
      editable = $("keepEditable").checked,
      added = [];
    const ok = await task("Preparando fotos…", async () => {
      try {
        // Use the exact reviewed bytes. Only explicitly copied, unreviewed
        // layouts need processing, one at a time.
        for (const photo of photos) {
          status(
            "Guardando foto " +
              (added.length + 1) +
              " de " +
              files.length +
              "…",
          );
          await pause(35);
          const { epd, thumb } = photo.proof ?? (await prepare(photo));
          const jpeg = editable
            ? await editableThumbnail(photo, thumb, (await processing).params)
            : thumb;
          added.push(await sendPhoto(photo.file, album, { epd, thumb: jpeg }));
        }
        const saved = await request("images?album=" + encode(album));
        if (
          !added.every((f) =>
            saved.some((item) => item.filename === f && item.thumbnail),
          )
        )
          throw Error("No se han podido comprobar todas las fotos.");
        if (now) {
          status("Actualizando la pantalla… Puede tardar medio minuto.");
          await request("display", { filepath: album + "/" + added[0] });
          await current();
        }
        info = await request("system-info");
      } catch (error) {
        if (added.length) {
          $("upload").hidden = true;
          throw Error(
            "Fotos guardadas en «" +
              friendly(album) +
              "» antes del error: " +
              added.length +
              ". " +
              error.message +
              " Cierra esta ventana y revisa el álbum.",
          );
        }
        throw error;
      } finally {
        if (added.length) await load(album, added[0]);
      }
    });
    if (ok)
      note(
        (many ? "Fotos guardadas en «" : "Foto guardada en «") +
          friendly(album) +
          "».",
      );
  };
};
let studioTimer, studioFrame, waitingFile, waitingPhoto;
function exitStudio() {
  if (!studioFrame) return;
  clearTimeout(studioTimer);
  studioFrame.remove();
  studioFrame = null;
  waitingFile = null;
  waitingPhoto = null;
  $("main").inert = false;
  $("studio").hidden = true;
  init();
}
function openStudio(view, file = null, color = false, photo = null) {
  if (studioFrame || working) return;
  close();
  waitingFile = file;
  waitingPhoto = photo;
  const host = $("studio");
  host.hidden = false;
  host.classList.add("waiting");
  $("main").inert = true;
  $("openingText").textContent = "Abriendo las herramientas…";
  studioFrame = document.createElement("iframe");
  studioFrame.title = "Herramientas de Mi marco";
  studioFrame.src =
    "/original?es=1&vista=" +
    view +
    "&album=" +
    encode(selected) +
    (color ? "&color=1" : "");
  host.append(studioFrame);
  studioTimer = setTimeout(() => {
    $("openingText").textContent =
      "El marco está tardando en responder. Comprueba el wifi.";
  }, 18000);
}
$("edit").onclick = () => openStudio("editar");
$("manage").onclick = () => openStudio("albumes");
$("exitStudio").onclick = exitStudio;
window.addEventListener("message", (event) => {
  if (
    !studioFrame ||
    event.source !== studioFrame.contentWindow ||
    event.origin !== location.origin
  )
    return;
  if (event.data?.kind === "marco-back") exitStudio();
  else if (event.data?.kind === "marco-ready") {
    clearTimeout(studioTimer);
    $("studio").classList.remove("waiting");
    if (waitingPhoto) {
      studioFrame.contentWindow.postMessage(
        { kind: "marco-edit", photo: waitingPhoto },
        location.origin,
      );
      waitingPhoto = null;
    } else if (waitingFile) {
      studioFrame.contentWindow.postMessage(
        { kind: "marco-file", file: waitingFile },
        location.origin,
      );
      waitingFile = null;
    }
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !sheet.open && !working && !$("picker").files.length)
    init();
});
init();
