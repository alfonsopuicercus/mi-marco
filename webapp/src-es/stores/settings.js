import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import {
  getPreset,
  getPresetOptions,
  SPECTRA6,
  getDefaultParams,
} from "@aitjcize/epaper-image-convert";
import { validateTimezone } from "../utils/timezone";
import { parseCron, SCHEDULE_SETTINGS } from "../utils/cron";
import { useAppStore } from "./app";

// Translate the firmware's diagnostics for display only. Preserve unrecognised
// details from other firmware versions so troubleshooting information isn't lost.
const frameMessages = new Map([
  ['mode must be "sta" or "hotspot"', "Elige el modo «sta» o «hotspot»."],
  ["A WiFi network name is required", "Introduce el nombre de la red wifi."],
  [
    "Could not join that network. Check the name and password, and that it is a 2.4 GHz network.",
    "No se ha podido conectar a esa red. Comprueba el nombre, la contraseña y que la red sea de 2,4 GHz.",
  ],
  [
    "Failed to connect to WiFi network. Please check SSID and password.",
    "No se ha podido conectar a la red wifi. Comprueba el nombre y la contraseña de la red.",
  ],
  ["WiFi unavailable", "La red wifi no está disponible."],
  ["Failed to save the WiFi network", "No se ha podido guardar la red wifi."],
  ["Failed to save the device password", "No se ha podido guardar la contraseña del marco."],
  [
    "Device password is too long (max 63 bytes)",
    "La contraseña del marco no puede superar los 63 bytes.",
  ],
  [
    "This frame has no storage to rotate from",
    "El marco no dispone de memoria para el cambio de fotos.",
  ],
  ["Invalid static IP address", "La dirección IP fija no es válida."],
  ["Invalid static netmask", "La máscara de subred no es válida."],
  ["Invalid static gateway", "La puerta de enlace no es válida."],
  ["Invalid DNS server address", "La dirección del servidor DNS no es válida."],
  ["Display rotation must be 0 or 180 degrees", "La pantalla solo admite giros de 0° o 180°."],
  ["Time zone must not be empty", "Indica la zona horaria."],
  [
    "Time zone must be printable ASCII",
    "Usa solo caracteres ASCII imprimibles en la zona horaria.",
  ],
  ["Failed to save the time zone", "No se ha podido guardar la zona horaria."],
  [
    "Low battery threshold must be between 5 and 50 percent",
    "El umbral de batería baja debe estar entre el 5 % y el 50 %.",
  ],
  ["Out of memory", "No queda memoria disponible."],
  ["Storage full while saving the image", "No queda espacio para guardar la foto."],
  ["No image URL set", "Falta la URL de la foto."],
  ["Failed to read downloaded image", "No se ha podido leer la foto descargada."],
  ["Failed to stage downloaded image", "No se ha podido preparar la foto descargada."],
  ["Failed to display fetched image", "No se ha podido mostrar la foto descargada."],
  ["Unsupported image format", "El formato de la foto no es compatible."],
  ["No data received from server", "El servidor no ha enviado datos."],
  [
    "Image URL must start with http:// or https://",
    "La URL de la foto debe empezar por http:// o https://.",
  ],
  [
    "Could not reach Home Assistant to check rotation",
    "No se ha podido consultar el cambio de fotos en Home Assistant.",
  ],
  ["Failed to save the schedules", "No se han podido guardar los horarios."],
  [
    "The schedules' settings are too large to save; shorten their tokens or headers",
    "Los horarios ocupan demasiado espacio. Acorta los tokens o las cabeceras.",
  ],
  ["Schedule must contain at least one rule", "El horario necesita al menos una regla."],
  ["Schedule rule must be a string", "Introduce la regla del horario como texto."],
  ["Cron expression too long", "La expresión cron es demasiado larga."],
  [
    "The image server must send rotate_schedules",
    "El servidor de fotos debe enviar el campo «rotate_schedules».",
  ],
  ["rotate_schedules must be a non-empty array", "Se necesita una lista con al menos un horario."],
  ["must be an object", "El horario debe ser un objeto JSON."],
  [
    "id must be 8 lowercase hex digits",
    "El identificador debe tener 8 dígitos hexadecimales en minúscula.",
  ],
  ['source must be "storage" or "url"', "Elige la memoria del marco o una URL como fuente."],
  ['order must be "random" or "sequential"', "Elige la reproducción aleatoria o en orden."],
  ["needs at least one cron rule", "Se necesita al menos una regla cron."],
  ["too many cron rules", "Hay demasiadas reglas cron."],
  ["invalid cron rule", "La regla cron no es válida."],
  ["url must start with http:// or https://", "La URL debe empezar por http:// o https://."],
  ["repeats another schedule's id", "Ya existe otro horario con ese identificador."],
  ["Invalid URL format", "El formato de la URL no es válido."],
  ["URL is empty", "Falta la URL."],
  ["TLS init failed", "No se ha podido iniciar la conexión TLS."],
  ["No certificate received from server", "El servidor no ha enviado ningún certificado."],
  [
    "Server sent only its certificate and no public CA vouches for it; pinning needs the issuing CA in the chain",
    "El servidor solo ha enviado su certificado y ninguna autoridad pública lo avala. Para fijarlo, debe incluir el certificado de la autoridad emisora.",
  ],
  [
    "No room for another pinned certificate; remove a self-signed server first",
    "No queda espacio para otro certificado. Elimina antes un servidor con certificado autofirmado.",
  ],
  [
    "The pinned certificates can't be read now; try again after a restart",
    "No se pueden leer los certificados fijados. Reinicia el marco y vuelve a intentarlo.",
  ],
  ["Failed to save the certificate", "No se ha podido guardar el certificado."],
]);

function frameMessage(message) {
  if (typeof message !== "string") return message;
  if (frameMessages.has(message)) return frameMessages.get(message);
  const schedule = message.match(/^Schedule (\d+): (.+)$/);
  if (schedule) return `Horario ${schedule[1]}. ${frameMessage(schedule[2])}`;
  const pin = "Failed to pin TLS certificate for image URL: ";
  if (message.startsWith(pin))
    return `No se ha podido fijar el certificado TLS de la foto. ${frameMessage(message.slice(pin.length))}`;
  if (
    message.startsWith("Server certificate not trusted:") ||
    message.startsWith("Server certificate is not issued by a public CA.")
  ) {
    return "No se ha podido verificar el certificado del servidor. Si confías en él, pulsa «Confiar en el certificado» debajo de la URL de la foto.";
  }
  return message
    .replace(/^Server returned HTTP (\d+)$/, "El servidor ha respondido con el código HTTP $1.")
    .replace(/^Connection failed /, "Error de conexión ")
    .replace(/^Failed to process image /, "Error al procesar la foto ")
    .replace(
      /^Image too large for storage \((\d+) KB, (\d+) KB free\)$/,
      "La foto ocupa $1 kB y solo quedan $2 kB libres."
    )
    .replace(
      /^Time zone is too long \(max (\d+) characters\)$/,
      "La zona horaria no puede superar los $1 caracteres."
    )
    .replace(/^Invalid cron expression: (.+)$/, "La expresión cron «$1» no es válida.")
    .replace(/^At most (\d+) schedules$/, "Se admiten hasta $1 horarios.")
    .replace(
      /^At most (\d+) cron rules across all schedules$/,
      "Se admiten hasta $1 reglas cron entre todos los horarios."
    )
    .replace(/^Too many schedule rules \(max (\d+)\)$/, "Se admiten hasta $1 reglas por horario.")
    .replace(/^(\w+) must be a string$/, "El campo «$1» debe ser de texto.")
    .replace(/^(\w+) must be true or false$/, "El campo «$1» debe valer «true» o «false».")
    .replace(/^(\w+) is too long \(max (\d+)\)$/, "El campo «$1» supera el límite de $2 bytes.");
}

// The pinned servers; firmware before per-server pins reports its one
export function pinnedServers(data) {
  if (Array.isArray(data.ca_cert_servers)) return data.ca_cert_servers;
  return data.ca_cert_set && data.ca_cert_server ? [data.ca_cert_server] : [];
}

export const useSettingsStore = defineStore("settings", () => {
  const API_BASE = "";

  // UI state
  const activeSettingsTab = ref("general");

  // Processing parameters
  const params = ref(getDefaultParams());

  // Device settings (UI representation)
  const deviceSettings = ref({
    // General
    deviceName: "PhotoFrame",
    // The POSIX TZ rule exactly as the device applies it (tzset). Kept
    // verbatim: a DST rule such as CET-1CEST,M3.5.0,M10.5.0/3 has no
    // numeric form, and reducing it to an offset would clobber it on save.
    timezone: "UTC0",
    ntpServer: "pool.ntp.org",
    // Network: static IP / DNS override (#43)
    ipMode: "dhcp",
    staticIp: "",
    staticNetmask: "255.255.255.0",
    staticGateway: "",
    dnsServer: "",
    displayOrientation: "landscape",
    displayRotationDeg: 180,
    wifiSsid: "",
    wifiPassword: "",
    // "sta" (the owner's network) or "hotspot" (the frame's own, #90)
    wifiMode: "sta",
    // Auto Rotate
    autoRotate: true,
    // Each schedule (#180): { id, cron: [rules], ...SCHEDULE_SETTINGS }; a
    // frame with them keeps every source setting there
    rotateSchedules: [{ id: "", cron: ["0 */12 *"], ...SCHEDULE_SETTINGS }],
    rotationMode: "storage",
    // Auto Rotate - SDCARD
    sdRotationMode: "random",
    // Auto Rotate - URL
    imageUrl: "",
    caCertSet: false,
    caCertServer: "", // a URL on the first pinned server
    caCertServers: [], // a URL on each pinned server
    lastFetchError: "",
    accessToken: "",
    // Write-only: the device reports only whether a password is set, never the
    // value. Blank means "leave whatever is stored alone".
    httpPassword: "",
    httpAuthEnabled: false,
    httpAuthWasEnabled: false,
    httpHeaderKey: "",
    httpHeaderValue: "",
    saveDownloadedImages: true,
    // Home Assistant
    haUrl: "",
    // Power
    deepSleepEnabled: true,
    lowBatteryIndicator: true,
    lowBatteryThreshold: 10,
    // Debugging
    debugLogEnabled: false,
    // AI API Keys (for client-side AI generation)
    aiCredentials: {
      openaiApiKey: "",
      googleApiKey: "",
    },
  });

  // ... (existing code)

  // Original config from server (for change detection)
  const originalConfig = ref({});
  // Whether the frame reports rotate_schedules (#180), or only rotate_cron
  const frameSchedules = ref(true);

  // The time zone rule as the device last reported or accepted it, so the UI
  // can tell a rule the user edited from one it merely loaded.
  const savedTimezone = ref("UTC0");

  // Orientation as currently saved/applied on the device. The image preview uses
  // this (not the live dropdown) so it only re-lays-out when the user saves.
  const appliedOrientation = ref("landscape");

  let originalParams = {};

  // Palette - use defaults from epaper-image-convert library
  const palette = ref({ ...SPECTRA6.perceived });

  // Preset
  const preset = ref("balanced");

  // Get preset names from library (excluding "custom")
  const presetNames = getPresetOptions().map((p) => p.value);

  // Keys to compare for preset matching
  const presetKeys = [
    "exposure",
    "saturation",
    "toneMode",
    "contrast",
    "strength",
    "shadowBoost",
    "highlightCompress",
    "midpoint",
    "colorMethod",
    "ditherAlgorithm",
    "compressDynamicRange",
  ];

  function matchesPreset(presetName, current) {
    const target = getPreset(presetName);
    if (!target) return false;

    for (const key of presetKeys) {
      if (!(key in target)) continue;
      const a = current[key];
      const b = target[key];
      // Compare numbers with a tolerance: the device persists floats as 32-bit,
      // so e.g. 1.4 round-trips as 1.39999998 and exact matching would never
      // detect the preset (it would fall back to "custom").
      if (typeof a === "number" && typeof b === "number") {
        if (Math.abs(a - b) > 1e-3) return false;
      } else if (a !== b) {
        return false;
      }
    }
    return true;
  }

  function derivePresetFromParams(current = params.value) {
    for (const name of presetNames) {
      if (matchesPreset(name, current)) return name;
    }
    return "custom";
  }

  // Actions
  function applyPreset(presetName) {
    const presetParams = getPreset(presetName);
    if (presetParams) {
      preset.value = presetName;
      // Copy only processing params (exclude name, title, description)
      // eslint-disable-next-line no-unused-vars
      const { name, title, description, ...processingParams } = presetParams;
      Object.assign(params.value, processingParams);
    }
  }

  watch(
    params,
    () => {
      preset.value = derivePresetFromParams();
    },
    { deep: true }
  );

  async function loadSettings() {
    try {
      const response = await fetch(`${API_BASE}/api/settings/processing`);
      if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
        return;
      }
      const data = await response.json();
      Object.assign(params.value, data);
      // Store original params for change detection
      originalParams = JSON.parse(JSON.stringify(data));
    } catch (_error) {
      console.log("Settings API not available (standalone mode)");
    }
  }

  // Whether the Image URL in the form is the one the frame has; the
  // trust-certificate action acts on the saved one.
  function isImageUrlSaved() {
    return (deviceSettings.value.imageUrl || "") === (originalConfig.value.image_url || "");
  }

  async function loadDeviceSettings() {
    try {
      const response = await fetch(`${API_BASE}/api/config`);
      if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
        return;
      }
      const data = await response.json();

      // Store original config for change detection
      originalConfig.value = JSON.parse(JSON.stringify(data));

      // Parse config into UI-friendly format
      deviceSettings.value.autoRotate = data.auto_rotate || false;

      // Rotation schedules, else a schedule per rule of rotate_cron, else the default
      const rules =
        Array.isArray(data.rotate_cron) && data.rotate_cron.length
          ? data.rotate_cron
          : ["0 */12 *"];
      deviceSettings.value.rotateSchedules =
        Array.isArray(data.rotate_schedules) && data.rotate_schedules.length
          ? JSON.parse(JSON.stringify(data.rotate_schedules))
          : rules.map((r) => ({ id: "", cron: [r], ...SCHEDULE_SETTINGS }));
      // An older firmware without them: unchanged schedules aren't sent
      frameSchedules.value = Array.isArray(data.rotate_schedules);
      if (!frameSchedules.value) {
        originalConfig.value.rotate_schedules = JSON.parse(
          JSON.stringify(deviceSettings.value.rotateSchedules)
        );
      }

      deviceSettings.value.displayRotationDeg = data.display_rotation_deg ?? 180;
      deviceSettings.value.imageUrl = data.image_url || "";
      deviceSettings.value.caCertSet = data.ca_cert_set || false;
      deviceSettings.value.caCertServer = data.ca_cert_server || "";
      deviceSettings.value.caCertServers = pinnedServers(data);
      deviceSettings.value.lastFetchError = frameMessage(data.last_fetch_error) || "";
      deviceSettings.value.deepSleepEnabled = data.deep_sleep_enabled !== false;
      deviceSettings.value.lowBatteryIndicator = data.low_battery_indicator !== false;
      deviceSettings.value.lowBatteryThreshold = data.low_battery_threshold ?? 10;
      deviceSettings.value.debugLogEnabled = data.debug_log_enabled === true;
      deviceSettings.value.haUrl = data.ha_url || "";
      deviceSettings.value.saveDownloadedImages = data.save_downloaded_images !== false;
      deviceSettings.value.accessToken = data.access_token || "";
      // The HTTP API password is never echoed back; keep the input blank and
      // track only whether one is configured.
      deviceSettings.value.httpPassword = "";
      deviceSettings.value.httpAuthEnabled = data.http_auth_enabled === true;
      deviceSettings.value.httpAuthWasEnabled = data.http_auth_enabled === true;
      deviceSettings.value.httpHeaderKey = data.http_header_key || "";
      deviceSettings.value.httpHeaderValue = data.http_header_value || "";
      deviceSettings.value.displayOrientation = data.display_orientation || "landscape";
      appliedOrientation.value = deviceSettings.value.displayOrientation;
      deviceSettings.value.rotationMode = data.rotation_mode || "storage";
      deviceSettings.value.sdRotationMode = data.sd_rotation_mode || "random";
      deviceSettings.value.deviceName = data.device_name || "PhotoFrame";
      deviceSettings.value.ntpServer = data.ntp_server || "pool.ntp.org";
      deviceSettings.value.ipMode = data.ip_mode || "dhcp";
      deviceSettings.value.staticIp = data.static_ip || "";
      deviceSettings.value.staticNetmask = data.static_netmask || "255.255.255.0";
      deviceSettings.value.staticGateway = data.static_gateway || "";
      deviceSettings.value.dnsServer = data.dns_server || "";
      deviceSettings.value.wifiSsid = data.wifi_ssid || "";
      // Don't load password from server for security
      deviceSettings.value.wifiPassword = "";
      deviceSettings.value.wifiMode = data.wifi_mode === "hotspot" ? "hotspot" : "sta";
      // A hotspot frame has no time server: it takes this device's clock
      if (deviceSettings.value.wifiMode === "hotspot") {
        syncClockFromBrowser();
      }

      // AI API Keys (for client-side AI generation)
      deviceSettings.value.aiCredentials.openaiApiKey = data.openai_api_key || "";
      deviceSettings.value.aiCredentials.googleApiKey = data.google_api_key || "";

      deviceSettings.value.timezone = data.timezone || "UTC0";
      savedTimezone.value = deviceSettings.value.timezone;

      // The form fills in defaults where the frame reports nothing (a netmask
      // never set, say); those count as unchanged, or every save sends them
      originalConfig.value = {
        ...originalConfig.value,
        ...JSON.parse(JSON.stringify(formConfig())),
      };
    } catch (_error) {
      console.log("Device settings API not available (standalone mode)");
    }
  }

  // The device stores at most this many bytes (HTTP_PASSWORD_MAX_LEN - 1).
  const HTTP_PASSWORD_MAX_BYTES = 63;

  // The password is write-only, so it never appears in originalConfig and
  // can't go through the changed-fields diff. Decide here whether this save
  // touches it: undefined leaves the stored password alone, "" clears it, and
  // a non-empty string sets it.
  function httpPasswordChange() {
    const { httpAuthEnabled, httpAuthWasEnabled, httpPassword } = deviceSettings.value;
    if (!httpAuthEnabled) {
      return { value: httpAuthWasEnabled ? "" : undefined };
    }
    if (!httpPassword) {
      // Blank keeps an existing password; there is nothing to keep when auth
      // is being switched on, and saving would silently leave it off.
      return httpAuthWasEnabled
        ? { value: undefined }
        : { error: "Introduce una contraseña para proteger el acceso al marco." };
    }
    if (new TextEncoder().encode(httpPassword).length > HTTP_PASSWORD_MAX_BYTES) {
      return {
        error: `La contraseña del marco no puede superar los ${HTTP_PASSWORD_MAX_BYTES} bytes.`,
      };
    }
    return { value: httpPassword };
  }

  // The device-wide source settings of a frame before #180; a frame with
  // schedules keeps them per schedule
  const LEGACY_SOURCE_KEYS = [
    "rotation_mode",
    "sd_rotation_mode",
    "image_url",
    "save_downloaded_images",
    "access_token",
    "http_header_key",
    "http_header_value",
  ];

  // The form's fields as /api/config names them
  function formConfig() {
    const config = formFields();
    if (frameSchedules.value) {
      for (const key of LEGACY_SOURCE_KEYS) delete config[key];
    }
    return config;
  }

  function formFields() {
    return {
      auto_rotate: deviceSettings.value.autoRotate,
      rotate_schedules: deviceSettings.value.rotateSchedules,
      display_rotation_deg: deviceSettings.value.displayRotationDeg,
      rotation_mode: deviceSettings.value.rotationMode,
      sd_rotation_mode: deviceSettings.value.sdRotationMode,
      image_url: deviceSettings.value.imageUrl,
      ha_url: deviceSettings.value.haUrl,
      deep_sleep_enabled: deviceSettings.value.deepSleepEnabled,
      low_battery_indicator: deviceSettings.value.lowBatteryIndicator,
      low_battery_threshold: deviceSettings.value.lowBatteryThreshold,
      debug_log_enabled: deviceSettings.value.debugLogEnabled,
      save_downloaded_images: deviceSettings.value.saveDownloadedImages,
      display_orientation: deviceSettings.value.displayOrientation,
      device_name: deviceSettings.value.deviceName,
      ntp_server: deviceSettings.value.ntpServer,
      ip_mode: deviceSettings.value.ipMode,
      static_ip: deviceSettings.value.staticIp,
      static_netmask: deviceSettings.value.staticNetmask,
      static_gateway: deviceSettings.value.staticGateway,
      dns_server: deviceSettings.value.dnsServer,
      timezone: deviceSettings.value.timezone,
      access_token: deviceSettings.value.accessToken,
      http_header_key: deviceSettings.value.httpHeaderKey,
      http_header_value: deviceSettings.value.httpHeaderValue,
      wifi_ssid: deviceSettings.value.wifiSsid,
      openai_api_key: deviceSettings.value.aiCredentials.openaiApiKey,
      google_api_key: deviceSettings.value.aiCredentials.googleApiKey,
    };
  }

  async function saveDeviceSettings() {
    const currentConfig = formConfig();

    // Only include password if it's been changed (not empty)
    if (deviceSettings.value.wifiPassword && deviceSettings.value.wifiPassword.length > 0) {
      currentConfig.wifi_password = deviceSettings.value.wifiPassword;
    }
    // A hotspot frame changes networks through switchWifiMode only
    if (deviceSettings.value.wifiMode === "hotspot") {
      delete currentConfig.wifi_ssid;
      delete currentConfig.wifi_password;
    }

    // Compare with original config and only send changed fields.
    // Arrays (rotate_schedules) need a value comparison, not reference equality.
    const changedFields = {};
    for (const key in currentConfig) {
      const cur = currentConfig[key];
      const orig = originalConfig.value[key];
      const differs =
        Array.isArray(cur) || Array.isArray(orig)
          ? JSON.stringify(cur) !== JSON.stringify(orig)
          : cur !== orig;
      if (differs) {
        changedFields[key] = cur;
      }
    }
    // A new or changed fixed interval starts on Guardar, even if its editor
    // closed minutes ago. Preserve every existing phase on unrelated edits.
    if (changedFields.rotate_schedules) {
      const now = Math.floor(Date.now() / 1000);
      const saved = originalConfig.value.rotate_schedules || [];
      changedFields.rotate_schedules = changedFields.rotate_schedules.map((schedule) => {
        if (schedule.cron.length !== 1) return schedule;
        const rule = parseCron(schedule.cron[0]);
        if (!rule?.elapsedMinutes) return schedule;
        const original = saved.find((s) => s.id === schedule.id);
        if (
          original?.cron.some((expr) => parseCron(expr)?.elapsedMinutes === rule.elapsedMinutes)
        ) {
          return schedule;
        }
        return { ...schedule, cron: [`@every ${rule.elapsedMinutes} ${now}`] };
      });
    }
    // An older firmware knows only rotate_cron
    if (changedFields.rotate_schedules && !frameSchedules.value) {
      changedFields.rotate_cron = changedFields.rotate_schedules.flatMap((s) => s.cron);
    }
    // Static mode checks the stored netmask, which may only be the form's
    // default on a frame that never had one
    if (changedFields.ip_mode === "static") {
      changedFields.static_netmask = currentConfig.static_netmask;
    }

    // Only a rule that is about to be sent is checked, so an odd value that
    // an older firmware let through can't block unrelated saves.
    if (changedFields.timezone !== undefined) {
      const tzError = validateTimezone(changedFields.timezone);
      if (tzError) {
        return { success: false, message: tzError };
      }
    }

    const passwordChange = httpPasswordChange();
    if (passwordChange.error) {
      return { success: false, message: passwordChange.error };
    }
    if (passwordChange.value !== undefined) {
      changedFields.http_password = passwordChange.value;
    }

    // If nothing changed, return success
    if (Object.keys(changedFields).length === 0) {
      return { success: true, message: "No hay cambios que guardar." };
    }

    // Check if WiFi credentials are being changed
    const wifiChanging =
      changedFields.wifi_ssid !== undefined || changedFields.wifi_password !== undefined;

    // The WiFi flow below polls /api/config to confirm the reconnect. If the
    // same save switched on the password, those polls would carry no
    // credentials, get a 401 and report a failed reconnect.
    if (wifiChanging && changedFields.http_password) {
      return {
        success: false,
        message: "Guarda por separado los cambios de la red wifi y los de la contraseña del marco.",
      };
    }

    if (wifiChanging) {
      return applyWifiChange(
        changedFields,
        changedFields.wifi_ssid || deviceSettings.value.wifiSsid
      );
    }

    // Normal save flow for non-WiFi changes
    try {
      const response = await fetch(`${API_BASE}/api/config`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changedFields),
      });

      const data = await response.json();

      if (data.status === "success") {
        // Update original config with new values. The write-only password
        // is not part of it; record only whether one is now set.
        const { http_password: savedPassword, ...savedFields } = changedFields;
        if (savedFields.rotate_schedules) {
          deviceSettings.value.rotateSchedules = JSON.parse(
            JSON.stringify(savedFields.rotate_schedules)
          );
        }
        Object.assign(originalConfig.value, savedFields);
        if (savedFields.timezone !== undefined) {
          savedTimezone.value = savedFields.timezone;
        }
        if (savedPassword !== undefined) {
          deviceSettings.value.httpAuthWasEnabled = savedPassword !== "";
          deviceSettings.value.httpPassword = "";
        }
        appliedOrientation.value = deviceSettings.value.displayOrientation;
        return { success: true, message: "Ajustes guardados." };
      } else {
        return {
          success: false,
          message: frameMessage(data.message) || "No se han podido guardar los ajustes.",
        };
      }
    } catch (error) {
      console.error("Error saving config:", error);
      return { success: false, message: "Error al guardar los ajustes." };
    }
  }

  // Sends a change of network (wifi_ssid / wifi_password among fields) and
  // waits for the frame to come back: on targetSsid, or reverted to its old
  // network when it couldn't join
  async function applyWifiChange(fields, targetSsid) {
    try {
      // Send the PATCH request (will likely fail with connection reset)
      await fetch(`${API_BASE}/api/config`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
    } catch (error) {
      // Expected - connection will reset when WiFi switches
      console.log("Connection reset during WiFi change (expected):", error.message);
    }

    // Wait for device to switch networks
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Retry logic to check if device is back online
    const maxRetries = 10;
    const retryDelay = 2000; // 2 seconds

    for (let i = 0; i < maxRetries; i++) {
      try {
        const statusResponse = await fetch(`${API_BASE}/api/config`, {
          method: "GET",
          signal: AbortSignal.timeout(3000), // 3 second timeout
        });

        console.log(`Retry ${i + 1}: status=${statusResponse.status}, ok=${statusResponse.ok}`);

        if (statusResponse.ok) {
          const data = await statusResponse.json();
          console.log(`Retry ${i + 1}: wifi_ssid="${data.wifi_ssid}", target="${targetSsid}"`);

          // Check if WiFi SSID actually changed
          if (data.wifi_ssid === targetSsid) {
            // Success! WiFi changed to new network
            console.log("WiFi change successful!");
            await loadDeviceSettings();
            return { success: true, message: "Ajustes de wifi actualizados." };
          } else {
            // Device came back but on old network (connection failed)
            console.log("WiFi change failed - device reverted to old network");
            await loadDeviceSettings();
            return {
              success: false,
              message:
                "El marco no ha podido conectarse a la nueva red wifi. Ha vuelto a la red anterior.",
            };
          }
        }
      } catch (retryError) {
        // Connection failed, retry
        console.log(`Retry ${i + 1}/${maxRetries} failed:`, retryError.message);
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }

    // If we get here, device didn't come back online
    return {
      success: false,
      message:
        "Tras cambiar de red wifi, el marco no ha vuelto a conectarse. Revisa los ajustes de red.",
    };
  }

  // Moves a frame on WiFi to another network; a blank password keeps the saved
  // one when the network stays the same
  async function changeWifiNetwork(ssid, password = "") {
    const fields = { wifi_ssid: ssid };
    if (password) fields.wifi_password = password;
    return applyWifiChange(fields, ssid);
  }

  async function loadPalette() {
    try {
      const response = await fetch(`${API_BASE}/api/settings/palette`);
      if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
        return;
      }
      const data = await response.json();
      palette.value = data;
    } catch (_error) {
      console.log("Palette API not available (standalone mode)");
    }
  }

  // Everything persisted to the device: the preset params plus the layout
  // fields, which are deliberately not part of preset identity
  const persistedKeys = [...presetKeys, "scaleMode", "backgroundColor"];

  function hasProcessingSettingsChanged() {
    const current = params.value;
    for (const key of persistedKeys) {
      if (current[key] !== originalParams[key]) {
        return true;
      }
    }
    return false;
  }

  async function saveSettings() {
    // Skip save if nothing changed
    if (!hasProcessingSettingsChanged()) {
      return true;
    }

    try {
      const response = await fetch(`${API_BASE}/api/settings/processing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params.value),
      });
      if (response.ok) {
        // Update original params after successful save
        originalParams = JSON.parse(JSON.stringify(params.value));
      }
      return response.ok;
    } catch (error) {
      console.error("Failed to save settings:", error);
      return false;
    }
  }

  async function savePalette() {
    try {
      const response = await fetch(`${API_BASE}/api/settings/palette`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(palette.value),
      });
      return response.ok;
    } catch (error) {
      console.error("Failed to save palette:", error);
      return false;
    }
  }

  // Bumped each time the frame's clock is set from this device
  const clockSets = ref(0);

  // Set the frame's clock from this device's when they are more than a minute
  // apart, or always when forced. Only a hotspot frame accepts it. Resolves
  // to whether it was set.
  async function syncClockFromBrowser(now = Date.now, force = false) {
    try {
      const browserTime = Math.floor(now() / 1000);
      if (!force) {
        const response = await fetch(`${API_BASE}/api/time`);
        if (!response.ok) return false;
        const { timestamp } = await response.json();
        if (typeof timestamp === "number" && Math.abs(browserTime - timestamp) <= 60) {
          return false;
        }
      }
      const set = await fetch(`${API_BASE}/api/time`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timestamp: browserTime }),
      });
      if (set.ok) clockSets.value++;
      return set.ok;
    } catch (error) {
      console.error("Setting the frame's clock failed:", error);
      return false;
    }
  }

  // Switch between the owner's network ("sta", with { ssid, password }) and the
  // standalone hotspot ("hotspot"). The frame tries the network first and
  // restarts into the new mode.
  async function switchWifiMode(mode, network = {}) {
    try {
      const response = await fetch(`${API_BASE}/api/wifi/mode`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, ...network }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          success: false,
          message: frameMessage(data.error) || `Error en la solicitud (${response.status}).`,
        };
      }
      if (data.restart === true) useAppStore().frameMoved = true;
      // Switching to the hotspot also names its network and new password
      return {
        success: true,
        restart: data.restart === true,
        ssid: data.ssid,
        password: data.password,
      };
    } catch (error) {
      console.error("Switching the WiFi mode failed:", error);
      return { success: false, message: "No se ha podido contactar con el marco." };
    }
  }

  async function factoryReset() {
    try {
      const response = await fetch(`${API_BASE}/api/factory-reset`, {
        method: "POST",
      });

      if (response.ok) {
        return {
          success: true,
          message:
            "Se han restablecido los ajustes de fábrica. El marco se está reiniciando. Conéctate a la red wifi «PhotoFrame - …» para configurarlo de nuevo.",
        };
      } else {
        return { success: false, message: "No se han podido restablecer los ajustes de fábrica." };
      }
    } catch (error) {
      console.error("Error performing factory reset:", error);
      return { success: false, message: "Error al restablecer los ajustes de fábrica." };
    }
  }

  // The schedule URLs the frame has saved, which it may be asked to trust
  const savedScheduleUrls = computed(() =>
    (originalConfig.value.rotate_schedules || []).map((s) => s.url).filter(Boolean)
  );

  return {
    activeSettingsTab,
    frameSchedules,
    savedScheduleUrls,
    params,
    deviceSettings,
    savedTimezone,
    appliedOrientation,
    palette,
    preset,
    presetNames,
    derivePresetFromParams,
    applyPreset,
    loadSettings,
    loadDeviceSettings,
    isImageUrlSaved,
    saveDeviceSettings,

    loadPalette,
    saveSettings,
    savePalette,
    factoryReset,
    clockSets,
    syncClockFromBrowser,
    switchWifiMode,
    changeWifiNetwork,
  };
});
