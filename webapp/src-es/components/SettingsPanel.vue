<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { useSettingsStore, useAppStore } from "../stores";
import { pinnedServers } from "../stores/settings";
import PaletteCalibration from "./PaletteCalibration.vue";
import GrayscaleCalibration from "./GrayscaleCalibration.vue";
import ProcessingControls from "./ProcessingControls.vue";
import RotationSchedule from "./RotationSchedule.vue";
import LastCrash from "./LastCrash.vue";
import PanelSelect from "./PanelSelect.vue";
import WifiModeCard from "./WifiModeCard.vue";
import { isValidCron } from "../utils/cron";
import { TIMEZONES } from "../data/timezones";
import {
  APPROXIMATE_ZONES,
  CUSTOM_ZONE,
  FIXED_OFFSET_ZONE,
  TIMEZONE_MAX_BYTES,
  browserTimeZone,
  fixedOffsetLabel,
  ruleForZone,
  validateTimezone,
  zoneForRule,
} from "../utils/timezone";
import { wideEditOn } from "../utils/uiPrefs";
import { looksLikeConfigExport, settingsNotTakenIn } from "../utils/configImport";

const settingsStore = useSettingsStore();
const appStore = useAppStore();

// The device rejects the entire config request when any schedule rule is
// invalid, empty or over the 7-rule budget — gate saving on the same checks.
const scheduleValid = computed(() => {
  const rules = (settingsStore.deviceSettings.rotateSchedules || []).flatMap((s) => s.cron);
  return rules.length >= 1 && rules.length <= 7 && rules.every((r) => isValidCron(r));
});

// Time zone picker. The store holds only the POSIX rule the device applies;
// the IANA name shown here is derived from it and never leaves the browser.
const browserZone = browserTimeZone();
const browserZoneKnown = ruleForZone(browserZone) !== null;
const showAdvancedTz = ref(false);
const trustingCert = ref(false);
const trustCertResult = ref(null); // { ok, text }

// Preserve diagnostic codes while localizing PhotoFrame's explanations.
const downloadErrors = new Map([
  ["No schedule has that URL", "Ningún horario usa esa URL."],
  ["Image URL is not an HTTPS URL", "La URL de la foto debe empezar por https://."],
  ["Failed to fetch", "Comprueba la conexión con el marco."],
  ["Load failed", "Comprueba la conexión con el marco."],
  ["Out of memory", "El marco no tiene suficiente memoria libre."],
  ["Failed to read downloaded image", "No se ha podido leer la foto descargada."],
  ["Failed to stage downloaded image", "No se ha podido preparar la foto descargada."],
  ["Failed to display fetched image", "No se ha podido mostrar la foto descargada."],
  ["No image URL set", "Falta la URL de la foto."],
  ["Unsupported image format", "El formato de la foto no es compatible."],
  ["No data received from server", "El servidor no ha enviado datos."],
  [
    "Could not reach Home Assistant to check rotation",
    "No se ha podido consultar el cambio de foto en Home Assistant.",
  ],
]);
function downloadReason(message) {
  return (
    downloadErrors.get(message) ||
    String(message)
      .replace(/^Server returned HTTP /, "El servidor respondió con el código HTTP ")
      .replace(/^Connection failed /, "Error de conexión ")
      .replace(/^Failed to process image /, "No se ha podido procesar la foto ")
  );
}

// Re-runs the frame's trust decision for a saved URL, the first URL
// schedule's without one (needed after a self-signed server changed its
// certificate; saving an unchanged URL does nothing).
async function requestTrust(url) {
  const response = await fetch("/api/trust-certificate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(url ? { url } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `HTTP ${response.status}`);
  }
  // Only the certificate state changed; a reload would discard unsaved edits.
  // Older firmware reports its one pin; newer whether this URL's server is pinned
  if (Array.isArray(data.ca_cert_servers)) {
    settingsStore.deviceSettings.caCertServers = data.ca_cert_servers;
    settingsStore.deviceSettings.caCertSet = data.ca_cert_servers.length > 0;
  } else {
    settingsStore.deviceSettings.caCertServers = pinnedServers(data);
    settingsStore.deviceSettings.caCertSet = !!data.ca_cert_set;
  }
  settingsStore.deviceSettings.caCertServer = data.ca_cert_server || "";
  settingsStore.deviceSettings.lastFetchError = "";
  return data.ca_cert_set
    ? "Certificado guardado."
    : "Una autoridad pública ha validado el certificado. No hace falta guardarlo.";
}

// For a schedule's URL (#180)
async function trustScheduleUrl(url) {
  try {
    return { ok: true, text: await requestTrust(url) };
  } catch (error) {
    return { ok: false, text: downloadReason(error.message) };
  }
}

async function trustCertificate() {
  trustingCert.value = true;
  trustCertResult.value = null;
  try {
    const text = await requestTrust();
    trustCertResult.value = { ok: true, text };
  } catch (error) {
    trustCertResult.value = { ok: false, text: downloadReason(error.message) };
  } finally {
    trustingCert.value = false;
  }
}

const timezoneRule = computed(() => settingsStore.deviceSettings.timezone);
// Only an edited rule is checked: a value an older firmware let through must
// not block saving unrelated settings (the store sends changed fields only).
const timezoneError = computed(() =>
  timezoneRule.value === settingsStore.savedTimezone ? "" : validateTimezone(timezoneRule.value)
);
const approximateNote = computed(() => APPROXIMATE_ZONES[selectedZone.value] ?? "");

const selectedZone = computed({
  get: () => zoneForRule(timezoneRule.value, browserZone),
  set: (name) => {
    // The two sentinel entries stand for the rule already stored, and
    // clearing the field (null) is not a choice either.
    const rule = ruleForZone(name);
    if (rule !== null) settingsStore.deviceSettings.timezone = rule;
  },
});

const timezoneItems = computed(() => {
  const items = Object.keys(TIMEZONES).map((name) => ({ title: name, value: name }));
  if (selectedZone.value === FIXED_OFFSET_ZONE) {
    const label = `Hora fija ${fixedOffsetLabel(timezoneRule.value)} (sin cambio de hora)`;
    items.unshift({ title: label, value: FIXED_OFFSET_ZONE });
  } else if (selectedZone.value === CUSTOM_ZONE) {
    items.unshift({ title: "Regla personalizada", value: CUSTOM_ZONE });
  }
  return items;
});

// A rule no zone in the table produces can only be edited as text, so open
// the field for it. It stays open (even if typing passes through a rule that
// maps to a zone) until the user collapses it.
watch(
  selectedZone,
  (zone) => {
    if (zone === CUSTOM_ZONE) showAdvancedTz.value = true;
  },
  { immediate: true }
);

const saveBlocker = computed(() => {
  if (!scheduleValid.value)
    return "Revisa el horario. Debe contener entre una y siete reglas válidas.";
  if (timezoneError.value) return "Corrige primero la regla de la zona horaria.";
  return "";
});

// Device time. The device reports its local wall-clock time as text; tick it
// forward from there instead of re-deriving local time from the TZ rule,
// which would need a POSIX DST evaluator in the browser.
const deviceTime = ref("");
const syncingTime = ref(false);
let deviceLocalMs = null; // device wall-clock time, parsed as if it were UTC
let receivedAt = 0; // Date.now() when it was reported
let lastTickHour = null; // hour of the last tick, null right after a report
let tickInterval = null;

function updateDisplayTime() {
  if (deviceLocalMs === null) return;
  const now = new Date(deviceLocalMs + (Date.now() - receivedAt));
  // toISOString() prints in UTC, i.e. the wall-clock numbers we stored
  deviceTime.value = now.toISOString().slice(0, 19).replace("T", " ");
  // A DST rule moves the device's clock on an hour boundary, which ticking
  // forward can't reproduce, so ask the device again whenever the hour rolls
  // over. That also corrects any drift.
  const hour = now.getUTCHours();
  if (lastTickHour !== null && hour !== lastTickHour) fetchDeviceTime();
  lastTickHour = hour;
}

function setDeviceTime(data) {
  // "YYYY-MM-DD HH:MM:SS" in the device's zone
  const wallClock = Date.parse(`${String(data.time ?? "").replace(" ", "T")}Z`);
  deviceLocalMs = Number.isFinite(wallClock) ? wallClock : Number(data.timestamp) * 1000;
  receivedAt = Date.now();
  lastTickHour = null; // a report is authoritative, not a rollover
  updateDisplayTime();
}

async function fetchDeviceTime() {
  try {
    const response = await fetch("/api/time");
    if (response.ok) {
      setDeviceTime(await response.json());
    }
  } catch (error) {
    console.error("No se ha podido obtener la hora del marco.", error);
  }
}

async function syncTime() {
  syncingTime.value = true;
  try {
    // A hotspot frame has no time server: it takes this device's clock
    if (settingsStore.deviceSettings.wifiMode === "hotspot") {
      await settingsStore.syncClockFromBrowser(Date.now, true);
      return;
    }
    const response = await fetch("/api/time/sync", { method: "POST" });
    if (response.ok) {
      const data = await response.json();
      if (data.status === "success") {
        setDeviceTime(data);
      }
    }
  } catch (error) {
    console.error("No se ha podido sincronizar la hora.", error);
  } finally {
    syncingTime.value = false;
  }
}

// The clock set from this device on loading a hotspot frame's settings
watch(() => settingsStore.clockSets, fetchDeviceTime);

onMounted(() => {
  fetchDeviceTime();
  // Tick every second to update display
  tickInterval = setInterval(updateDisplayTime, 1000);
});

onUnmounted(() => {
  if (tickInterval) {
    clearInterval(tickInterval);
  }
});

const tab = computed({
  get: () => settingsStore.activeSettingsTab,
  set: (val) => (settingsStore.activeSettingsTab = val),
});

const orientationOptions = computed(() => {
  const width = appStore.systemInfo.width || 800;
  const height = appStore.systemInfo.height || 480;
  const maxDim = Math.max(width, height);
  const minDim = Math.min(width, height);

  return [
    { title: `Horizontal (${maxDim}×${minDim})`, value: "landscape" },
    { title: `Vertical (${minDim}×${maxDim})`, value: "portrait" },
  ];
});

// 90/270 would swap the panel's logical dimensions, which the streaming
// pipeline and dimensionless .epdgz payloads can't represent; portrait
// mounting is handled by the orientation setting instead
const rotationOptions = [
  { title: "0°", value: 0 },
  { title: "180°", value: 180 },
];

const rotationModeOptions = computed(() => {
  // A standalone hotspot has no network to fetch an image from
  const options =
    settingsStore.deviceSettings.wifiMode === "hotspot" ? [] : [{ title: "URL", value: "url" }];
  if (appStore.systemInfo.sdcard_inserted || appStore.systemInfo.has_flash_storage) {
    options.unshift({ title: "Memoria del marco", value: "storage" });
  }
  return options;
});

// What a schedule may be set to: hotspot mode rotates from storage only while
// it lasts (wifi_mode_rotation), so a URL schedule is kept, not refused
const scheduleSourceOptions = computed(() => {
  const options = [{ title: "URL", value: "url" }];
  if (hasStorage.value) {
    options.unshift({ title: "Memoria del marco", value: "storage" });
  }
  return options;
});

// A frame before #180: one source for every rule, so its settings show
function usesSource(source) {
  return settingsStore.deviceSettings.rotationMode === source;
}
const hasStorage = computed(
  () => !!(appStore.systemInfo.sdcard_inserted || appStore.systemInfo.has_flash_storage)
);

const sdRotationModeOptions = [
  { title: "Aleatorio", value: "random" },
  { title: "En orden", value: "sequential" },
];

const saving = ref(false);
const saveSuccess = ref(false);

function onPresetChange(preset) {
  if (preset !== "custom") {
    settingsStore.applyPreset(preset);
  }
}

function onParamsUpdate(newParams) {
  Object.assign(settingsStore.params, newParams);
}

const saveMessage = ref("");
const saveError = ref(false);

const showFactoryResetDialog = ref(false);
const resetting = ref(false);
const showImportDialog = ref(false);
const importData = ref(null);
const importFileName = ref("");

async function exportConfig() {
  try {
    const [configRes, processingRes, paletteRes, systemInfoRes] = await Promise.all([
      fetch("/api/config"),
      fetch("/api/settings/processing"),
      fetch("/api/settings/palette"),
      fetch("/api/system-info"),
    ]);

    const exported = {};

    if (configRes.ok) {
      const config = await configRes.json();
      // Remove sensitive fields
      delete config.wifi_password;
      exported.config = config;
    }
    if (processingRes.ok) exported.processing = await processingRes.json();
    if (paletteRes.ok) exported.palette = await paletteRes.json();
    if (systemInfoRes.ok) {
      // What the panel is, so photoframe-process / epaper-image-convert can
      // size and dither for it from this file alone (--device-config). Only
      // the identity fields: the rest of /api/system-info is runtime state.
      // Import ignores this block.
      const info = await systemInfoRes.json();
      exported.system_info = {
        board_name: info.board_name,
        display_type: info.display_type,
        width: info.width,
        height: info.height,
        version: info.version,
      };
    }

    const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const deviceName = settingsStore.deviceSettings.deviceName || "photoframe";
    a.download = `${deviceName.toLowerCase().replace(/\s+/g, "-")}-config.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error("No se han podido exportar los ajustes.", error);
  }
}

const downloadingLog = ref(false);

async function downloadDebugLog() {
  downloadingLog.value = true;
  try {
    const response = await fetch("/api/debug/log");
    if (!response.ok) {
      saveError.value = true;
      saveMessage.value = "No hay registros de diagnóstico disponibles.";
      setTimeout(() => (saveError.value = false), 5000);
      return;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const deviceName = settingsStore.deviceSettings.deviceName || "photoframe";
    a.download = `${deviceName.toLowerCase().replace(/\s+/g, "-")}-debug.log`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error("No se ha podido descargar el registro.", error);
    saveError.value = true;
    saveMessage.value = "No se han podido descargar los registros.";
    setTimeout(() => (saveError.value = false), 5000);
  } finally {
    downloadingLog.value = false;
  }
}

const clearingLog = ref(false);

async function clearDebugLog() {
  clearingLog.value = true;
  try {
    const response = await fetch("/api/debug/log", { method: "DELETE" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    saveSuccess.value = true;
    saveMessage.value = "Registros borrados.";
    setTimeout(() => (saveSuccess.value = false), 3000);
  } catch (error) {
    console.error("No se han podido borrar los registros.", error);
    saveError.value = true;
    saveMessage.value = "No se han podido borrar los registros.";
    setTimeout(() => (saveError.value = false), 5000);
  } finally {
    clearingLog.value = false;
  }
}

async function settingsNotTaken(config) {
  if (!config || typeof config !== "object") return [];
  try {
    const response = await fetch("/api/config");
    if (!response.ok) return [];
    return settingsNotTakenIn(config, await response.json());
  } catch {
    return []; // nothing to compare with: say nothing rather than guess
  }
}

function onImportFileSelected(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  importFileName.value = file.name;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      importData.value = JSON.parse(e.target.result);
      if (!looksLikeConfigExport(importData.value)) {
        importData.value = null;
        saveError.value = true;
        saveMessage.value = "Este archivo no contiene ajustes del marco.";
        setTimeout(() => (saveError.value = false), 5000);
        return;
      }
      showImportDialog.value = true;
    } catch {
      saveError.value = true;
      saveMessage.value = "El archivo JSON no es válido.";
      setTimeout(() => (saveError.value = false), 5000);
    }
  };
  reader.readAsText(file);
  // Reset input so the same file can be selected again
  event.target.value = "";
}

async function performImport() {
  if (!importData.value) return;

  showImportDialog.value = false;
  saving.value = true;

  try {
    // One at a time, config last: a config that sets the device password
    // turns authentication on, and any request still in flight without
    // credentials would then be refused with a 401.
    const requests = [];
    if (importData.value.processing) {
      requests.push(["/api/settings/processing", "POST", importData.value.processing]);
    }
    if (importData.value.palette) {
      requests.push(["/api/settings/palette", "POST", importData.value.palette]);
    }
    if (importData.value.config) {
      requests.push(["/api/config", "PATCH", importData.value.config]);
    }
    for (const [url, method, body] of requests) {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        // the frame says why (an invalid rule, a WiFi network it cannot join, ...): show it
        let detail = "";
        try {
          detail = (await response.json()).message || "";
        } catch {
          // not JSON: the status alone
        }
        throw Object.assign(
          new Error(`Error HTTP ${response.status} al ejecutar ${method} ${url}`),
          {
            detail,
          }
        );
      }
    }

    // Reload all settings from device
    await Promise.all([
      settingsStore.loadDeviceSettings(),
      settingsStore.loadSettings(),
      settingsStore.loadPalette(),
    ]);

    // The device password is write-only: an export records only whether one
    // was set, and http_auth_enabled is informational to the firmware. So an
    // import can neither restore a password nor, deliberately, drop one --
    // silently opening a protected frame is the worse surprise. Compare what
    // the file says against what the device reports now and say so if they
    // differ, rather than claim the import reproduced the exported state.
    const importedAuth = importData.value.config?.http_auth_enabled;
    const deviceAuth = settingsStore.deviceSettings.httpAuthEnabled;
    let authNote = "";
    if (typeof importedAuth === "boolean" && importedAuth !== deviceAuth) {
      authNote = importedAuth
        ? " La copia no incluye la contraseña del marco. Vuelve a definirla en General → Opciones avanzadas para proteger el acceso."
        : " Se ha conservado la contraseña del marco. Puedes desactivarla en General → Opciones avanzadas.";
    }

    const notTaken = await settingsNotTaken(importData.value.config);
    const shown =
      notTaken.slice(0, 6).join(", ") +
      (notTaken.length > 6 ? ` y ${notTaken.length - 6} más` : "");
    const taken = notTaken.length
      ? `Ajustes importados. El marco no ha confirmado la importación de estos campos. Revisa el formato y los valores de ${shown}.`
      : "";
    saveSuccess.value = true;
    saveError.value = false;
    saveMessage.value = taken
      ? `${taken}${authNote}`
      : authNote
        ? `Ajustes importados.${authNote}`
        : "Ajustes importados.";
    setTimeout(() => (saveSuccess.value = false), authNote || taken ? 10000 : 3000);
  } catch (error) {
    console.error("No se han podido importar los ajustes.", error);
    saveError.value = true;
    saveMessage.value = error.detail
      ? `No se han podido importar los ajustes. ${error.detail}`
      : "No se han podido importar los ajustes.";
    setTimeout(() => (saveError.value = false), 5000);
  } finally {
    saving.value = false;
    importData.value = null;
  }
}

async function saveSettings() {
  saving.value = true;

  // Save processing settings first, then device settings. Not in parallel: the
  // device PATCH may switch on the HTTP password, after which any request
  // still in flight without credentials is refused with a 401.
  const processingSuccess = await settingsStore.saveSettings();
  const deviceResult = await settingsStore.saveDeviceSettings();

  saving.value = false;

  if (deviceResult.success && processingSuccess) {
    saveSuccess.value = true;
    saveError.value = false;
    saveMessage.value = deviceResult.message || "Ajustes guardados.";
    setTimeout(() => (saveSuccess.value = false), 3000);

    // Refresh device time in case timezone changed
    await fetchDeviceTime();
  } else {
    // Show error message
    saveError.value = true;
    saveSuccess.value = false;
    saveMessage.value = deviceResult.message || "No se han podido guardar los ajustes.";
    setTimeout(() => (saveError.value = false), 5000);
  }
}

async function performFactoryReset() {
  resetting.value = true;
  const result = await settingsStore.factoryReset();
  resetting.value = false;
  showFactoryResetDialog.value = false;

  if (result.success) {
    saveSuccess.value = true;
    saveError.value = false;
    saveMessage.value = result.message;
    setTimeout(() => (saveSuccess.value = false), 3000);
  } else {
    saveError.value = true;
    saveSuccess.value = false;
    saveMessage.value = result.message;
    setTimeout(() => (saveError.value = false), 5000);
  }
}
</script>

<template>
  <div>
    <v-card style="overflow: visible">
      <v-card-title class="d-flex align-center">
        <v-icon icon="mdi-cog" class="mr-2" />
        Ajustes
      </v-card-title>

      <v-tabs v-model="tab" color="primary" show-arrows density="compact">
        <v-tab value="general"> General </v-tab>
        <v-tab value="autoRotate"> Cambio de foto </v-tab>
        <v-tab value="power"> Energía </v-tab>
        <v-tab value="homeAssistant"> Home Assistant </v-tab>
        <v-tab value="processing"> Procesamiento </v-tab>
        <v-tab value="ai"> Crear con IA </v-tab>
        <v-tab value="calibration">
          {{ appStore.isGrayscale ? "Escala de grises" : "Paleta" }}
        </v-tab>
        <v-tab value="maintenance"> Mantenimiento </v-tab>
      </v-tabs>

      <v-card-text>
        <v-tabs-window v-model="tab">
          <!-- General Tab -->
          <v-tabs-window-item value="general">
            <v-row class="mt-2">
              <v-col cols="12" md="6">
                <v-text-field
                  v-model="settingsStore.deviceSettings.deviceName"
                  label="Nombre del marco"
                  variant="outlined"
                  hint="Determina la dirección local del marco. Por ejemplo, Marco de casa → marco-de-casa.local."
                  persistent-hint
                />
              </v-col>
            </v-row>

            <v-row>
              <v-col cols="12" md="6">
                <v-select
                  v-model="settingsStore.deviceSettings.displayOrientation"
                  :items="orientationOptions"
                  item-title="title"
                  item-value="value"
                  label="Orientación de la pantalla"
                  variant="outlined"
                  hide-details
                />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  v-model="settingsStore.deviceSettings.displayRotationDeg"
                  :items="rotationOptions"
                  item-title="title"
                  item-value="value"
                  label="Giro de la pantalla (grados)"
                  variant="outlined"
                  hide-details
                />
              </v-col>
            </v-row>

            <PanelSelect />

            <v-row>
              <v-col cols="12" md="6">
                <v-text-field
                  :model-value="deviceTime || 'Cargando…'"
                  label="Hora del marco"
                  variant="outlined"
                  readonly
                  :hint="
                    settingsStore.deviceSettings.wifiMode === 'hotspot'
                      ? 'Usa la hora de este dispositivo para poner el marco en hora.'
                      : 'Pulsa Sincronizar para obtener la hora del servidor NTP.'
                  "
                  persistent-hint
                >
                  <template #append-inner>
                    <v-btn
                      icon
                      variant="text"
                      size="small"
                      :loading="syncingTime"
                      @click="syncTime"
                    >
                      <v-icon>mdi-sync</v-icon>
                      <v-tooltip activator="parent" location="top">{{
                        settingsStore.deviceSettings.wifiMode === "hotspot"
                          ? "Usar esta hora"
                          : "Sincronizar"
                      }}</v-tooltip>
                    </v-btn>
                  </template>
                </v-text-field>
              </v-col>
              <v-col cols="12" md="6">
                <!-- Its extras sit inside the field, as Hora del marco's sync does, so
                     the row stays one field and one hint line on each side -->
                <v-autocomplete
                  v-model="selectedZone"
                  :items="timezoneItems"
                  label="Zona horaria"
                  variant="outlined"
                  auto-select-first
                  :hint="`El cambio de foto sigue esta zona horaria · Regla POSIX ${timezoneRule}`"
                  persistent-hint
                >
                  <template #append-inner>
                    <v-btn
                      v-if="browserZoneKnown"
                      icon
                      variant="text"
                      size="small"
                      :aria-label="`Usar la zona horaria del navegador (${browserZone})`"
                      :disabled="selectedZone === browserZone"
                      @mousedown.stop
                      @keydown.stop
                      @click.stop="selectedZone = browserZone"
                    >
                      <v-icon>mdi-web</v-icon>
                      <v-tooltip activator="parent" location="top">
                        Usar la zona horaria del navegador ({{ browserZone }})
                      </v-tooltip>
                    </v-btn>
                    <v-btn
                      icon
                      variant="text"
                      size="small"
                      aria-label="Editar la regla avanzada de zona horaria POSIX"
                      @mousedown.stop
                      @keydown.stop
                      @click.stop="showAdvancedTz = !showAdvancedTz"
                    >
                      <v-icon>mdi-pencil</v-icon>
                      <v-tooltip activator="parent" location="top"
                        >Editar la regla de zona horaria POSIX</v-tooltip
                      >
                    </v-btn>
                  </template>
                </v-autocomplete>
                <div v-if="approximateNote" class="text-caption text-warning mt-1">
                  {{ approximateNote }}
                </div>
                <v-expand-transition>
                  <v-text-field
                    v-if="showAdvancedTz"
                    v-model="settingsStore.deviceSettings.timezone"
                    label="Regla de zona horaria POSIX"
                    variant="outlined"
                    density="compact"
                    class="mt-2"
                    :maxlength="TIMEZONE_MAX_BYTES"
                    :error-messages="timezoneError ? [timezoneError] : []"
                    hint="Usa una regla compatible con tzset(), como EST5EDT,M3.2.0,M11.1.0. Para ir ocho horas por delante de UTC, escribe UTC-8. POSIX invierte el signo."
                    persistent-hint
                  />
                </v-expand-transition>
              </v-col>
            </v-row>

            <v-row>
              <v-col cols="12">
                <WifiModeCard />
              </v-col>
            </v-row>

            <!-- Advanced (#43, #130, #161): collapsed by default — NTP, static IP,
                 DNS override, the device password and mirroring the panel are
                 tinkerer territory. -->
            <v-expansion-panels class="mt-2" variant="accordion">
              <v-expansion-panel title="Opciones avanzadas" elevation="0">
                <v-expansion-panel-text>
                  <v-row>
                    <v-col cols="12" md="6">
                      <v-text-field
                        v-model="settingsStore.deviceSettings.ntpServer"
                        label="Servidor NTP"
                        variant="outlined"
                        hint="Por ejemplo, pool.ntp.org o una IP de tu red."
                        persistent-hint
                      />
                    </v-col>
                    <v-col cols="12" md="6">
                      <v-select
                        v-model="settingsStore.deviceSettings.ipMode"
                        :items="[
                          { title: 'Automática (DHCP)', value: 'dhcp' },
                          { title: 'IP fija', value: 'static' },
                        ]"
                        label="Configuración de IP"
                        variant="outlined"
                        hint="Se aplicará cuando el marco se reinicie o salga del reposo."
                        persistent-hint
                      />
                    </v-col>
                  </v-row>
                  <v-row v-if="settingsStore.deviceSettings.ipMode === 'static'">
                    <v-col cols="12" md="4">
                      <v-text-field
                        v-model="settingsStore.deviceSettings.staticIp"
                        label="Dirección IP"
                        variant="outlined"
                        placeholder="192.168.1.50"
                      />
                    </v-col>
                    <v-col cols="12" md="4">
                      <v-text-field
                        v-model="settingsStore.deviceSettings.staticNetmask"
                        label="Máscara de red"
                        variant="outlined"
                      />
                    </v-col>
                    <v-col cols="12" md="4">
                      <v-text-field
                        v-model="settingsStore.deviceSettings.staticGateway"
                        label="Puerta de enlace"
                        variant="outlined"
                        placeholder="192.168.1.1"
                      />
                    </v-col>
                  </v-row>
                  <v-row>
                    <v-col cols="12" md="6">
                      <v-text-field
                        v-model="settingsStore.deviceSettings.dnsServer"
                        label="Servidor DNS"
                        variant="outlined"
                        :hint="
                          settingsStore.deviceSettings.ipMode === 'static'
                            ? 'Déjalo vacío para usar la puerta de enlace.'
                            : 'Déjalo vacío para usar el servidor DNS que asigne el router por DHCP.'
                        "
                        persistent-hint
                      />
                    </v-col>
                  </v-row>
                  <v-switch
                    v-model="settingsStore.deviceSettings.httpAuthEnabled"
                    label="Pedir contraseña para acceder al marco desde el navegador"
                    color="primary"
                    class="mt-6"
                    hide-details
                  />
                  <div class="text-caption text-medium-emphasis mb-2">
                    Desactivado de forma predeterminada. Actívalo si compartes la red con otras
                    personas.
                  </div>
                  <v-text-field
                    v-if="settingsStore.deviceSettings.httpAuthEnabled"
                    v-model="settingsStore.deviceSettings.httpPassword"
                    :label="
                      settingsStore.deviceSettings.httpAuthEnabled &&
                      settingsStore.deviceSettings.httpPassword === '' &&
                      settingsStore.deviceSettings.httpAuthWasEnabled
                        ? 'Contraseña (déjala en blanco para conservarla)'
                        : 'Contraseña'
                    "
                    type="password"
                    maxlength="63"
                    variant="outlined"
                    hint="Puedes usar cualquier nombre de usuario. Solo se comprueba la contraseña."
                    persistent-hint
                    class="mt-2"
                  />
                  <v-alert
                    v-if="settingsStore.deviceSettings.httpAuthEnabled"
                    type="warning"
                    variant="tonal"
                    density="compact"
                    class="mt-3"
                  >
                    Usa la misma contraseña en el servidor PhotoFrame, en Home Assistant y en la
                    aplicación móvil para que sigan sincronizándose. Las versiones antiguas no
                    pueden enviarla. El marco usa HTTP sin cifrar. Quien pueda interceptar el
                    tráfico de la red podría leer la contraseña.
                  </v-alert>
                </v-expansion-panel-text>
              </v-expansion-panel>
            </v-expansion-panels>
          </v-tabs-window-item>

          <!-- Auto Rotate Tab -->
          <v-tabs-window-item value="autoRotate">
            <v-switch
              v-model="settingsStore.deviceSettings.autoRotate"
              label="Cambiar de foto automáticamente"
              color="primary"
              class="mb-2"
              hide-details
            />

            <!-- Nothing here applies while auto-rotate is off -->
            <v-expand-transition>
              <!-- When it rotates, then what it shows -->
              <div v-if="settingsStore.deviceSettings.autoRotate" class="ml-sm-10">
                <RotationSchedule
                  v-model="settingsStore.deviceSettings.rotateSchedules"
                  :schedule-settings="settingsStore.frameSchedules"
                  :source-options="scheduleSourceOptions"
                  :can-save-downloads="hasStorage"
                  :ca-cert-servers="settingsStore.deviceSettings.caCertServers"
                  :saved-urls="settingsStore.savedScheduleUrls"
                  :trust="trustScheduleUrl"
                />

                <v-alert
                  v-if="settingsStore.frameSchedules && settingsStore.deviceSettings.lastFetchError"
                  type="error"
                  variant="tonal"
                  density="compact"
                  class="mt-4"
                >
                  <strong>Último error de descarga</strong> ·
                  {{ downloadReason(settingsStore.deviceSettings.lastFetchError) }}
                </v-alert>

                <!-- A frame before #180: one source for every rule. Grouped like
                     the WiFi card -->
                <v-card v-if="!settingsStore.frameSchedules" variant="outlined" class="mt-6">
                  <v-card-title class="text-subtitle-1">Origen de las fotos</v-card-title>
                  <!-- Room for the first field's floating label -->
                  <v-card-text class="pt-2">
                    <v-select
                      v-model="settingsStore.deviceSettings.rotationMode"
                      :items="rotationModeOptions"
                      item-title="title"
                      item-value="value"
                      label="Origen del cambio de foto"
                      variant="outlined"
                      class="mb-4"
                    />

                    <v-expand-transition>
                      <div v-if="usesSource('storage')" class="mb-4">
                        <v-select
                          v-model="settingsStore.deviceSettings.sdRotationMode"
                          :items="sdRotationModeOptions"
                          item-title="title"
                          item-value="value"
                          label="Orden"
                          variant="outlined"
                          hide-details
                        />
                      </div>
                    </v-expand-transition>

                    <v-expand-transition>
                      <div v-if="usesSource('url')" class="mb-4">
                        <v-text-field
                          v-model="settingsStore.deviceSettings.imageUrl"
                          label="URL de la foto"
                          variant="outlined"
                          hide-details
                          class="mb-4"
                        />

                        <div
                          v-if="settingsStore.deviceSettings.caCertSet"
                          class="mb-4 d-flex flex-column ga-1"
                        >
                          <v-chip
                            color="success"
                            size="small"
                            variant="tonal"
                            style="align-self: flex-start"
                          >
                            <v-icon start>mdi-check-circle</v-icon>
                            Certificado guardado
                          </v-chip>
                          <div class="text-caption text-medium-emphasis">
                            El marco ha guardado el certificado de este servidor porque ninguna
                            autoridad pública lo ha validado. Si el servidor obtiene un certificado
                            de confianza, el marco retirará el anterior. Si cambia un certificado
                            autofirmado, pulsa «Confiar en el certificado» para aceptar el nuevo.
                          </div>
                        </div>

                        <div
                          v-if="settingsStore.deviceSettings.imageUrl?.startsWith('https://')"
                          class="mb-4 d-flex flex-wrap align-center ga-2"
                        >
                          <v-btn
                            variant="tonal"
                            size="small"
                            prepend-icon="mdi-certificate"
                            :loading="trustingCert"
                            :disabled="!settingsStore.isImageUrlSaved()"
                            @click="trustCertificate"
                          >
                            Confiar en el certificado
                          </v-btn>
                          <span
                            v-if="!settingsStore.isImageUrlSaved()"
                            class="text-caption text-medium-emphasis"
                          >
                            Guarda primero la URL.
                          </span>
                          <span
                            v-else-if="trustCertResult"
                            class="text-caption"
                            :class="trustCertResult.ok ? 'text-success' : 'text-error'"
                          >
                            {{ trustCertResult.text }}
                          </span>
                        </div>

                        <v-alert
                          v-if="settingsStore.deviceSettings.lastFetchError"
                          type="error"
                          variant="tonal"
                          density="compact"
                          class="mb-4"
                        >
                          <strong>Último error de descarga</strong> ·
                          {{ downloadReason(settingsStore.deviceSettings.lastFetchError) }}
                        </v-alert>

                        <v-checkbox
                          v-if="hasStorage"
                          v-model="settingsStore.deviceSettings.saveDownloadedImages"
                          label="Guardar las fotos descargadas en el álbum Descargas"
                          color="primary"
                          class="mb-8"
                          hide-details
                        />

                        <v-text-field
                          v-model="settingsStore.deviceSettings.accessToken"
                          label="Token de acceso"
                          variant="outlined"
                          hint="Se envía en la cabecera Authorization con el prefijo Bearer."
                          persistent-hint
                          class="mt-4"
                        />

                        <v-row class="mt-4">
                          <v-col cols="12" md="6">
                            <v-text-field
                              v-model="settingsStore.deviceSettings.httpHeaderKey"
                              label="Nombre de la cabecera personalizada"
                              variant="outlined"
                            />
                          </v-col>
                          <v-col cols="12" md="6">
                            <v-text-field
                              v-model="settingsStore.deviceSettings.httpHeaderValue"
                              label="Valor de la cabecera personalizada"
                              variant="outlined"
                            />
                          </v-col>
                        </v-row>
                      </div>
                    </v-expand-transition>
                  </v-card-text>
                </v-card>
              </div>
            </v-expand-transition>
          </v-tabs-window-item>

          <!-- Power Tab -->
          <v-tabs-window-item value="power">
            <v-switch
              v-model="settingsStore.deviceSettings.deepSleepEnabled"
              label="Activar el reposo profundo"
              color="primary"
              hide-details
              class="mb-4"
            />

            <v-expand-transition>
              <v-alert
                v-if="!settingsStore.deviceSettings.deepSleepEnabled"
                type="warning"
                variant="tonal"
              >
                <strong>Consumo de energía</strong><br />
                Sin reposo profundo, la web del marco está siempre disponible y el consumo de
                energía aumenta mucho. Desactiva el reposo solo si el marco está siempre conectado
                por USB.
              </v-alert>
            </v-expand-transition>

            <v-divider class="my-4" />

            <v-switch
              v-model="settingsStore.deviceSettings.lowBatteryIndicator"
              label="Mostrar un aviso de batería baja en la foto"
              color="primary"
              hint="Cuando la batería llegue al límite indicado o baje de él, verás un icono en la esquina superior derecha. Se oculta durante la carga o al conectar el marco por USB."
              persistent-hint
              class="mb-4"
            />

            <v-slider
              v-model="settingsStore.deviceSettings.lowBatteryThreshold"
              :disabled="!settingsStore.deviceSettings.lowBatteryIndicator"
              aria-labelledby="low-battery-threshold-label"
              :min="5"
              :max="50"
              :step="5"
              thumb-label="always"
              color="primary"
              class="mt-6"
            >
              <!-- Vuetify doesn't tie its label to the slider thumb: name it here -->
              <template #label>
                <v-label id="low-battery-threshold-label" class="v-slider__label">
                  Umbral de batería baja
                </v-label>
              </template>
              <template #thumb-label="{ modelValue }"> {{ modelValue }}% </template>
            </v-slider>
          </v-tabs-window-item>

          <!-- Home Assistant Tab -->
          <v-tabs-window-item class="mt-2" value="homeAssistant">
            <v-text-field
              v-model="settingsStore.deviceSettings.haUrl"
              label="URL de Home Assistant"
              variant="outlined"
              placeholder="http://homeassistant.local:8123"
              hint="Permite recibir fotos de Home Assistant y enviarle el nivel de batería."
              persistent-hint
            />
          </v-tabs-window-item>

          <!-- Processing Tab -->
          <v-tabs-window-item value="processing">
            <div class="mt-2">
              <v-alert v-if="wideEditOn" type="info" variant="tonal" density="compact">
                En la vista ampliada, los ajustes están junto a la vista previa. Para verlos aquí,
                desactiva la vista ampliada con el icono de pantalla dividida al subir una foto.
              </v-alert>
              <ProcessingControls
                v-else
                :params="settingsStore.params"
                :preset="settingsStore.preset"
                @update:params="onParamsUpdate"
                @update:preset="settingsStore.preset = $event"
                @preset-change="onPresetChange"
              />
            </div>
          </v-tabs-window-item>

          <!-- AI Generation Tab -->
          <v-tabs-window-item value="ai">
            <v-alert type="info" variant="tonal" density="compact" class="mt-2 mb-4">
              Las claves de API permiten generar imágenes con IA desde el navegador al subir una
              foto.
            </v-alert>

            <v-text-field
              v-model="settingsStore.deviceSettings.aiCredentials.openaiApiKey"
              label="Clave de API de OpenAI"
              variant="outlined"
              type="password"
              placeholder="sk-..."
              hint="Consigue tu clave de API en platform.openai.com"
              persistent-hint
              class="mb-4"
            >
              <template #message>
                Consigue tu clave de API en
                <a
                  href="https://platform.openai.com/api-keys"
                  target="_blank"
                  class="text-primary text-decoration-none"
                  >platform.openai.com</a
                >
              </template>
            </v-text-field>

            <v-text-field
              v-model="settingsStore.deviceSettings.aiCredentials.googleApiKey"
              label="Clave de API de Google Gemini"
              variant="outlined"
              type="password"
              hint="Consigue tu clave de API en aistudio.google.com"
              persistent-hint
              class="mb-4"
            >
              <template #message>
                Consigue tu clave de API en
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  class="text-primary text-decoration-none"
                  >aistudio.google.com</a
                >
              </template>
            </v-text-field>
          </v-tabs-window-item>

          <!-- Calibration Tab -->
          <v-tabs-window-item value="calibration">
            <GrayscaleCalibration v-if="appStore.isGrayscale" />
            <PaletteCalibration v-else />
          </v-tabs-window-item>

          <!-- Maintenance Tab -->
          <v-tabs-window-item value="maintenance">
            <div class="text-subtitle-1 mt-2 mb-4">Copia de los ajustes</div>
            <v-row>
              <v-col cols="12">
                <v-btn variant="outlined" class="mr-2" @click="exportConfig">
                  <v-icon start>mdi-download</v-icon>
                  Exportar ajustes
                </v-btn>
                <v-btn variant="outlined" @click="$refs.importInput.click()">
                  <v-icon start>mdi-upload</v-icon>
                  Importar ajustes
                </v-btn>
                <input
                  ref="importInput"
                  type="file"
                  accept=".json"
                  style="display: none"
                  @change="onImportFileSelected"
                />
              </v-col>
            </v-row>

            <v-divider class="my-6" />

            <div class="text-subtitle-1 mb-4">Registros de diagnóstico</div>
            <v-row>
              <v-col cols="12">
                <v-switch
                  v-model="settingsStore.deviceSettings.debugLogEnabled"
                  label="Guardar los mensajes de la consola en el marco"
                  color="primary"
                  hide-details
                  class="mb-2"
                />
                <v-expand-transition>
                  <v-alert
                    v-if="settingsStore.deviceSettings.debugLogEnabled"
                    type="info"
                    variant="tonal"
                    density="compact"
                    class="mb-4"
                  >
                    Cuando guardes los ajustes, el marco conservará las últimas líneas de la consola
                    en su memoria.
                  </v-alert>
                </v-expand-transition>
                <v-btn
                  variant="outlined"
                  class="mr-2"
                  :loading="downloadingLog"
                  @click="downloadDebugLog"
                >
                  <v-icon start>mdi-download</v-icon>
                  Descargar registros
                </v-btn>
                <v-btn variant="outlined" :loading="clearingLog" @click="clearDebugLog">
                  <v-icon start>mdi-delete</v-icon>
                  Borrar registros
                </v-btn>
              </v-col>
            </v-row>

            <v-divider class="my-6" />

            <LastCrash />

            <div class="text-subtitle-1 mb-4">Restablecer ajustes de fábrica</div>
            <v-row>
              <v-col cols="12">
                <v-btn color="error" variant="outlined" @click="showFactoryResetDialog = true">
                  <v-icon start>mdi-restore-alert</v-icon>
                  Restablecer el marco
                </v-btn>
              </v-col>
            </v-row>
          </v-tabs-window-item>
        </v-tabs-window>
      </v-card-text>

      <v-card-actions class="px-4 pb-4">
        <v-spacer />
        <v-fade-transition>
          <v-chip v-if="saveSuccess" color="success" variant="tonal">
            <v-icon icon="mdi-check" start />
            {{ saveMessage || "Ajustes guardados." }}
          </v-chip>
          <v-chip v-else-if="saveError" color="error" variant="tonal">
            <v-icon icon="mdi-alert-circle" start />
            {{ saveMessage || "No se han podido guardar los ajustes." }}
          </v-chip>
        </v-fade-transition>
        <v-tooltip :text="saveBlocker" location="top" :disabled="!saveBlocker">
          <template #activator="{ props: tooltipProps }">
            <span v-bind="tooltipProps">
              <v-btn
                color="primary"
                :loading="saving"
                :disabled="!!saveBlocker"
                @click="saveSettings"
              >
                <v-icon icon="mdi-content-save" start />
                Guardar ajustes
              </v-btn>
            </span>
          </template>
        </v-tooltip>
      </v-card-actions>
    </v-card>

    <!-- Restablecer ajustes de fábrica Confirmation Dialog -->
    <v-dialog v-model="showFactoryResetDialog" max-width="500">
      <v-card>
        <v-card-title class="text-h5 text-error">
          <v-icon icon="mdi-alert" class="mr-2" />
          ¿Restablecer el marco?
        </v-card-title>
        <v-card-text>
          <v-alert type="error" variant="tonal" class="mb-4">
            <div class="text-subtitle-2 mb-2">Esta acción no se puede deshacer.</div>
            <div class="text-body-2">
              Se borrarán de forma permanente todos estos ajustes del marco.
            </div>
            <ul class="mt-2">
              <li>Nombre y contraseña de la red wifi</li>
              <li>Ajustes de procesamiento de fotos</li>
              <li>Configuración del marco</li>
              <li>Todos los ajustes personalizados</li>
            </ul>
          </v-alert>
          <div class="text-body-1 mb-3">
            El marco se reiniciará con los ajustes de fábrica. ¿Quieres continuar?
          </div>
          <v-alert type="info" variant="tonal" density="compact">
            <div class="text-body-2">
              <strong>Después del reinicio</strong>, conecta el móvil a la red wifi que muestre el
              marco. Usa el código QR de la pantalla para configurarlo de nuevo.
            </div>
          </v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="showFactoryResetDialog = false">Cancelar</v-btn>
          <v-btn color="error" variant="flat" :loading="resetting" @click="performFactoryReset">
            Restablecer
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <!-- Importar ajustes Confirmation Dialog -->
    <v-dialog v-model="showImportDialog" max-width="500">
      <v-card>
        <v-card-title>
          <v-icon icon="mdi-upload" class="mr-2" />
          Importar ajustes
        </v-card-title>
        <v-card-text>
          <v-alert type="warning" variant="tonal" class="mb-4">
            Los ajustes del archivo sustituirán a los actuales.
          </v-alert>
          <div class="text-body-2 mb-2">
            Archivo <strong>{{ importFileName }}</strong>
          </div>
          <div v-if="importData" class="text-body-2">
            Se importarán estas secciones
            <ul class="mt-1 ml-4">
              <li v-if="importData.config">Ajustes del marco</li>
              <li v-if="importData.processing">Ajustes de procesamiento</li>
              <li v-if="importData.palette">Calibración de la paleta</li>
            </ul>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="showImportDialog = false">Cancelar</v-btn>
          <v-btn color="primary" variant="flat" @click="performImport"> Importar </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped></style>
