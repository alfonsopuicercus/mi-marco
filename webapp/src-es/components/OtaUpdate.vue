<script setup>
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useAppStore } from "../stores";

const appStore = useAppStore();

const currentVersion = ref("Cargando…");
const latestVersion = ref("-");
const otaState = ref("idle");
const progress = ref(0);
const errorMessage = ref("");
const rolledBackVersion = ref("");
const autoUpdate = ref(false);
const savingAutoUpdate = ref(false);
// The frame has no "up to date" state: a check that finds nothing leaves it
// idle, which after a check asked for here means it's on the latest release
const checkRequested = ref(false);
// Installing from a file is for frames that can't reach GitHub (#181), so it
// stays out of the way until asked for
const showUpload = ref(false);
const firmwareFile = ref(null);
const uploading = ref(false);
const firmwareFileName = computed(
  () => `esp32-photoframe-${appStore.systemInfo.board_name || "<placa>"}.bin`
);

let statusPollInterval = null;

const updateAvailable = computed(() => otaState.value === "update_available");
const checking = computed(() => otaState.value === "checking");
const installing = computed(
  () => otaState.value === "downloading" || otaState.value === "installing"
);

// Keep the firmware's wire format intact and translate only the displayed reason.
const otaReasons = new Map([
  [
    "The firmware installed last is still on trial; try again in a few minutes",
    "El marco está comprobando la versión recién instalada. Espera cinco minutos antes de volver a intentarlo.",
  ],
  [
    "A firmware check or update is already running",
    "Ya hay una comprobación o actualización en curso.",
  ],
  [
    "No update available or update already in progress",
    "No hay una versión nueva disponible o ya se está instalando.",
  ],
  ["No partition to install into", "No hay una partición disponible para la instalación."],
  ["The file is not a firmware for this frame", "Este archivo no sirve para este marco."],
  ["Out of memory", "El marco no tiene suficiente memoria libre."],
  ["The upload was interrupted", "Se ha interrumpido el envío del archivo."],
  ["The file is not a PhotoFrame firmware", "El archivo no contiene firmware de PhotoFrame."],
  ["Failed to start the install", "No se ha podido iniciar la instalación."],
  ["Failed to start OTA update", "No se ha podido iniciar la actualización."],
  ["Failed to write the firmware", "No se ha podido guardar el firmware en el marco."],
  ["The firmware is for another board", "El firmware es para otra placa."],
  ["Firmware update took too long", "Se ha agotado el tiempo de actualización."],
  ["Failed to finish the install", "No se ha podido terminar la instalación."],
  ["Failed to switch to the new firmware", "No se ha podido activar el nuevo firmware."],
  ["Firmware validation failed", "El archivo de firmware no ha superado la verificación."],
  ["Failed to finalize OTA update", "No se ha podido completar la actualización."],
  ["OTA update failed", "No se ha podido actualizar el marco."],
  ["Failed to start update", "No se ha podido iniciar la actualización."],
  [
    "Failed to check for updates",
    "No se han podido consultar las actualizaciones. Comprueba la conexión a internet.",
  ],
  ["Failed to fetch", "Comprueba la conexión con el marco."],
  ["Load failed", "Comprueba la conexión con el marco."],
]);

function otaReason(message) {
  if (message?.startsWith("Not an app image"))
    return "Selecciona el archivo de la aplicación para tu placa. El archivo combinado no es compatible.";
  return otaReasons.get(message) || message;
}

const statusMessage = computed(() => {
  switch (otaState.value) {
    case "idle":
      return "";
    case "checking":
      return "Buscando actualizaciones…";
    case "update_available":
      return `Versión ${latestVersion.value} disponible`;
    case "downloading":
      return "Descargando el firmware…";
    case "installing":
      return "Instalando el firmware…";
    case "uploading":
      return "Enviando el archivo al marco e instalándolo…";
    case "success":
      return "Actualización instalada. El marco se reiniciará en unos segundos.";
    case "error":
      return errorMessage.value || "No se ha podido actualizar el marco.";
    case "up_to_date":
      return "Ya tienes la última versión.";
    default:
      return "";
  }
});

const statusType = computed(() => {
  switch (otaState.value) {
    case "update_available":
    case "success":
      return "success";
    case "error":
      return "error";
    case "checking":
    case "downloading":
    case "installing":
    case "uploading":
      return "info";
    default:
      return "info";
  }
});

async function loadOTAStatus() {
  try {
    const response = await fetch("/api/ota/status");
    if (!response.ok) return;

    const data = await response.json();

    currentVersion.value = data.current_version || "Desconocida";
    latestVersion.value = data.latest_version || "—";
    const state = data.state || "idle";
    otaState.value = state === "idle" && checkRequested.value ? "up_to_date" : state;
    progress.value = data.progress_percent || 0;
    errorMessage.value = otaReason(data.error_message) || "";
    rolledBackVersion.value = data.rolled_back_version || "";
  } catch (error) {
    console.error("No se ha podido consultar el estado de la actualización.", error);
  }
}

async function loadAutoUpdate() {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) return;
    const data = await response.json();
    autoUpdate.value = data.auto_update === true;
  } catch (error) {
    console.error("No se ha podido consultar el ajuste de actualizaciones automáticas.", error);
  }
}

// Saved on its own as soon as it is switched, like the Check and Install buttons
async function saveAutoUpdate(enabled) {
  savingAutoUpdate.value = true;
  try {
    const response = await fetch("/api/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_update: enabled }),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
  } catch (error) {
    autoUpdate.value = !enabled;
    errorMessage.value =
      "No se ha podido guardar el ajuste de actualizaciones automáticas. " +
      otaReason(error.message);
    otaState.value = "error";
  } finally {
    savingAutoUpdate.value = false;
  }
}

async function checkForUpdate() {
  checkRequested.value = false;
  try {
    const response = await fetch("/api/ota/check", { method: "POST" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    checkRequested.value = true;

    // Start polling for status updates
    startStatusPolling();

    // Immediately reload status
    await loadOTAStatus();
  } catch (error) {
    errorMessage.value = "No se han podido buscar actualizaciones. " + otaReason(error.message);
    otaState.value = "error";
  }
}

async function installUpdate() {
  try {
    const response = await fetch("/api/ota/update", { method: "POST" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    // A refused install still answers 200, with the frame's reason
    const result = await response.json().catch(() => ({}));
    if (result.status === "error") {
      throw new Error(result.message || "El marco ha rechazado la actualización.");
    }

    // Start polling for status updates
    startStatusPolling();

    // Immediately reload status
    await loadOTAStatus();
  } catch (error) {
    errorMessage.value = "No se ha podido instalar la actualización. " + otaReason(error.message);
    otaState.value = "error";
  }
}

// The frame reads the whole file before answering, and restarts once it is
// installed, so its answer is the result
async function uploadFirmware() {
  const file = Array.isArray(firmwareFile.value) ? firmwareFile.value[0] : firmwareFile.value;
  if (!file) return;
  uploading.value = true;
  otaState.value = "uploading";
  try {
    const response = await fetch("/api/ota/upload", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    let message = "";
    try {
      message = (await response.json()).message || "";
    } catch {
      // not JSON: an older firmware without this endpoint, or a proxy's page
    }
    if (!response.ok) {
      throw new Error(message || `HTTP ${response.status}`);
    }
    otaState.value = "success";
  } catch (error) {
    errorMessage.value = "No se ha podido instalar el archivo. " + otaReason(error.message);
    otaState.value = "error";
  } finally {
    uploading.value = false;
  }
}

function startStatusPolling() {
  // Clear any existing interval
  stopStatusPolling();

  // Poll every second
  statusPollInterval = setInterval(async () => {
    await loadOTAStatus();

    // Stop polling if we're in a terminal state
    if (
      otaState.value === "idle" ||
      otaState.value === "update_available" ||
      otaState.value === "success" ||
      otaState.value === "error" ||
      otaState.value === "up_to_date"
    ) {
      stopStatusPolling();
    }
  }, 1000);
}

function stopStatusPolling() {
  if (statusPollInterval) {
    clearInterval(statusPollInterval);
    statusPollInterval = null;
  }
}

onMounted(() => {
  loadOTAStatus();
  loadAutoUpdate();
});

onUnmounted(() => {
  stopStatusPolling();
});
</script>

<template>
  <v-card style="overflow: visible">
    <v-card-title class="d-flex align-center">
      <v-icon icon="mdi-cellphone-arrow-down" class="mr-2" />
      Actualizar el firmware
    </v-card-title>

    <v-card-text>
      <v-alert type="warning" variant="tonal" class="mb-4">
        <strong>El firmware oficial sustituirá Mi marco.</strong>
        Si instalas una versión oficial de PhotoFrame, perderás esta interfaz en español. Para
        conservarla, deja desactivadas las actualizaciones automáticas e instala solo archivos
        preparados para Mi marco.
      </v-alert>
      <p class="text-body-2 text-grey mb-4">
        Puedes consultar las versiones de GitHub sin instalar nada.
      </p>

      <v-row align="center">
        <v-col cols="12" md="4">
          <v-list-item>
            <v-list-item-title class="text-body-2 text-grey"> Versión actual </v-list-item-title>
            <v-list-item-subtitle class="text-h6">
              {{ currentVersion }}
            </v-list-item-subtitle>
          </v-list-item>
        </v-col>

        <v-col cols="12" md="4">
          <v-list-item>
            <v-list-item-title class="text-body-2 text-grey"> Última versión </v-list-item-title>
            <v-list-item-subtitle class="text-h6">
              <span :class="{ 'text-success': updateAvailable }">
                {{ latestVersion }}
              </span>
            </v-list-item-subtitle>
          </v-list-item>
        </v-col>

        <v-col cols="12" md="4" class="d-flex flex-wrap justify-end gap-2">
          <v-btn variant="outlined" :loading="checking" class="mr-2" @click="checkForUpdate">
            <v-icon icon="mdi-refresh" start />
            Buscar
          </v-btn>

          <v-btn
            v-if="updateAvailable"
            color="primary"
            :loading="installing"
            @click="installUpdate"
          >
            <v-icon icon="mdi-download" start />
            Instalar
          </v-btn>
        </v-col>
      </v-row>

      <v-switch
        v-model="autoUpdate"
        label="Actualizar el firmware automáticamente"
        color="primary"
        class="mt-2"
        :loading="savingAutoUpdate"
        :disabled="savingAutoUpdate"
        hint="El marco buscará e instalará el firmware oficial una vez al día. Si está en reposo, lo hará al activarse según el horario, después de mostrar la siguiente foto."
        persistent-hint
        @update:model-value="saveAutoUpdate"
      />

      <v-switch
        v-model="showUpload"
        label="Instalar desde un archivo"
        color="primary"
        class="mt-2"
        hint="Usa un archivo .bin compatible con la placa del marco."
        persistent-hint
      />

      <v-expand-transition>
        <div v-if="showUpload" class="mt-4">
          <p class="text-body-2 mb-2">
            Selecciona el archivo de Mi marco. Si prefieres volver a PhotoFrame, descarga
            <code>{{ firmwareFileName }}</code> de la
            <a href="https://github.com/aitjcize/esp32-photoframe/releases" target="_blank"
              >página de versiones</a
            >. Evita el archivo combinado («merged»). El marco se reiniciará y recuperará la versión
            anterior si la nueva falla varias veces.
          </p>
          <div class="d-flex align-center ga-2">
            <v-file-input
              v-model="firmwareFile"
              accept=".bin"
              label="Archivo de firmware"
              variant="outlined"
              density="compact"
              prepend-icon="mdi-upload"
              hide-details
              :disabled="uploading"
            />
            <v-btn
              color="primary"
              :loading="uploading"
              :disabled="!firmwareFile || (Array.isArray(firmwareFile) && !firmwareFile.length)"
              @click="uploadFirmware"
            >
              Instalar archivo
            </v-btn>
          </div>
        </div>
      </v-expand-transition>

      <v-alert
        v-if="rolledBackVersion"
        type="warning"
        variant="tonal"
        class="mt-4"
        density="compact"
      >
        La versión {{ rolledBackVersion }} no arrancó bien. El marco ha vuelto a la versión
        {{ currentVersion }}. No instalará {{ rolledBackVersion }} automáticamente. Puedes
        instalarla aquí si lo deseas.
      </v-alert>

      <!-- Progress Bar -->
      <v-expand-transition>
        <div v-if="installing" class="mt-4">
          <v-progress-linear :model-value="progress" color="primary" height="8" rounded />
          <p class="text-body-2 text-center mt-2">{{ progress }}%</p>
        </div>
      </v-expand-transition>

      <!-- Status Message -->
      <v-alert
        v-if="statusMessage"
        :type="statusType"
        variant="tonal"
        class="mt-4"
        density="compact"
      >
        {{ statusMessage }}
      </v-alert>
    </v-card-text>
  </v-card>
</template>
