<script setup>
import { computed, onMounted, onUnmounted, ref, nextTick } from "vue";
import { useAppStore, useSettingsStore } from "../stores";
import AppHeader from "../components/AppHeader.vue";
import AlbumGallery from "../components/AlbumGallery.vue";
import ImageUpload from "../components/ImageUpload.vue";
import SettingsPanel from "../components/SettingsPanel.vue";
import OtaUpdate from "../components/OtaUpdate.vue";

const query = new URLSearchParams(location.search);
const sections = [
  ["editar", "Editar foto"],
  ["albumes", "Álbumes"],
  ["ajustes", "Ajustes"],
];
const section = ref(
  query.get("vista") === "actualizar" || sections.some((x) => x[0] === query.get("vista"))
    ? query.get("vista")
    : "editar"
);
const embedded = window.parent !== window;
const loaded = ref(false),
  uploader = ref(null);
function back() {
  if (embedded) window.parent.postMessage({ kind: "marco-back" }, location.origin);
  else location.assign("/");
}
function change(name) {
  section.value = name;
  window.scrollTo(0, 0);
}
const fromHome = ref(false);
const editingSaved = computed(() => uploader.value?.editingSaved);
function editPhoto(photo, home = false) {
  if (editingSaved.value || photo?.album !== appStore.selectedAlbum) return;
  fromHome.value = home;
  change("editar");
  uploader.value?.editSaved(photo);
}
function closeEdit() {
  if (fromHome.value) back();
  else change("albumes");
}
function receive(event) {
  if (!embedded || event.source !== parent || event.origin !== location.origin) return;
  if (event.data?.kind === "marco-file" && event.data.file instanceof File)
    uploader.value?.processFile(event.data.file);
  if (event.data?.kind === "marco-edit" && event.data.photo) editPhoto(event.data.photo, true);
}
const appStore = useAppStore();
const settingsStore = useSettingsStore();

onMounted(async () => {
  // Load system info first to check for SD card
  await appStore.loadSystemInfo();

  await Promise.all([
    appStore.loadBatteryStatus(),
    appStore.loadAlbums(),
    settingsStore.loadSettings(),
    settingsStore.loadDeviceSettings(),
    settingsStore.loadPalette(),
  ]);
  const album = query.get("album");
  appStore.selectAlbum(appStore.albums.some((a) => a.name === album) ? album : "Default");
  if (section.value === "ajustes")
    settingsStore.activeSettingsTab = query.get("color") === "1" ? "processing" : "general";
  loaded.value = true;
  await nextTick();
  if (embedded) window.parent.postMessage({ kind: "marco-ready" }, location.origin);

  // Refresh battery every 30s
  setInterval(() => appStore.loadBatteryStatus(), 30000);
});

// Keep the device awake while the webapp is open and focused.
// Pause polling when the tab is hidden, and ping immediately on re-focus.
// If a ping fails the device has gone to deep sleep (unreachable), so we
// surface a hint telling the user which physical button wakes their board.
const KEEP_ALIVE_INTERVAL = 30000;
const WAKE_RETRY_INTERVAL = 5000;
let keepAliveInterval = null;
let wakeRetryInterval = null;

const deviceAsleep = ref(false);
const wakeupKeyName = computed(
  () => appStore.systemInfo.wakeup_key_name?.replace("Button", "botón") || "botón de encendido"
);

async function pingKeepAlive() {
  const alive = await appStore.keepAlive();
  deviceAsleep.value = !alive;
  if (alive) {
    stopWakeRetry();
  } else {
    startWakeRetry();
  }
  return alive;
}

// While the device is unreachable, poll faster so the hint clears promptly
// once the user presses the wakeup button.
function startWakeRetry() {
  if (wakeRetryInterval) return;
  wakeRetryInterval = setInterval(pingKeepAlive, WAKE_RETRY_INTERVAL);
}

function stopWakeRetry() {
  if (wakeRetryInterval) {
    clearInterval(wakeRetryInterval);
    wakeRetryInterval = null;
  }
}

function startKeepAlive() {
  if (keepAliveInterval) return;
  pingKeepAlive();
  keepAliveInterval = setInterval(pingKeepAlive, KEEP_ALIVE_INTERVAL);
}

function stopKeepAlive() {
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
}

function handleVisibilityChange() {
  if (document.visibilityState === "visible") {
    startKeepAlive();
  } else {
    // Don't poll while hidden/unfocused.
    stopKeepAlive();
    stopWakeRetry();
  }
}

onMounted(() => {
  window.addEventListener("message", receive);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  if (document.visibilityState === "visible") {
    startKeepAlive();
  }
});

onUnmounted(() => {
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  stopKeepAlive();
  stopWakeRetry();
});
</script>

<template>
  <v-app class="marco-suite">
    <v-main>
      <div class="marco-wrap">
        <AppHeader :inert="uploader?.savingEdit" @back="back" />
        <nav v-show="!editingSaved" class="marco-nav" aria-label="Herramientas">
          <button
            v-for="[key, name] in sections"
            :key="key"
            type="button"
            :aria-pressed="section === key"
            @click="change(key)"
          >
            {{ name }}
          </button>
        </nav>
        <v-progress-linear
          v-if="!loaded"
          indeterminate
          color="primary"
          aria-label="Conectando con el marco"
        />
        <div v-show="loaded && section === 'editar'">
          <ImageUpload ref="uploader" @close-edit="closeEdit" />
        </div>
        <div v-show="loaded && section === 'albumes'">
          <AlbumGallery
            @edit="editPhoto"
            v-if="appStore.systemInfo.sdcard_inserted || appStore.systemInfo.has_flash_storage"
          />
          <p v-else>No se detecta almacenamiento para los álbumes.</p>
        </div>
        <div v-show="loaded && (section === 'ajustes' || section === 'actualizar')">
          <SettingsPanel v-show="section === 'ajustes'" />
          <OtaUpdate class="mt-6" :quick="section === 'actualizar'" />
          <a v-if="!embedded" href="/original" class="original-link">Interfaz original en inglés</a>
        </div>
      </div>
    </v-main>
    <v-dialog v-model="deviceAsleep" max-width="420" persistent>
      <v-card>
        <v-card-title>El marco no responde</v-card-title>
        <v-card-text
          >Comprueba el wifi. Si el marco está en reposo, pulsa el {{ wakeupKeyName }} y vuelve a
          intentarlo.</v-card-text
        >
        <v-card-actions
          ><v-btn @click="back">Volver</v-btn><v-spacer /><v-btn
            color="primary"
            @click="pingKeepAlive"
            >Reintentar</v-btn
          ></v-card-actions
        >
      </v-card>
    </v-dialog>
  </v-app>
</template>
<style>
.marco-suite {
  font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  color: #211f1a;
}
.marco-wrap {
  width: min(1120px, 100%);
  margin: 0 auto;
  padding: max(8px, env(safe-area-inset-top)) 16px max(35px, env(safe-area-inset-bottom));
}
.marco-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  min-height: 54px;
}
.marco-back {
  display: flex;
  gap: 4px;
  align-items: center;
  font:
    bold 29px/1.3 Georgia,
    serif;
  letter-spacing: -0.7px;
  min-height: 46px;
  color: #191917;
}
.marco-nav {
  display: flex;
  align-items: center;
  width: 100%;
  margin-bottom: 20px;
  gap: 18px;
  border-bottom: 1px solid #d6cec1;
}
.marco-nav button {
  min-height: 44px;
  border-bottom: 3px solid transparent;
  padding: 0 6px;
  font-size: 17px;
  font-family: Georgia, serif;
}
.marco-nav button[aria-pressed="true"] {
  color: #00534b;
  border-color: #00534b;
  font-weight: bold;
}
.marco-suite .v-card {
  border-radius: 16px;
  box-shadow: none;
  border: 1px solid #e4dccf;
}
.marco-suite .v-card-title {
  font-family: Georgia, serif;
  font-weight: bold;
  font-size: 21px;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.35;
  padding-top: 16px;
  padding-bottom: 14px;
}
.marco-suite .v-card-subtitle {
  opacity: 1;
  font-size: 16px;
  font-weight: 600;
  white-space: normal;
}
.marco-suite .v-btn,
.v-theme--familia .v-btn {
  text-transform: none;
  letter-spacing: 0;
  font-weight: 600;
}
.marco-suite .v-btn:not(.v-btn--icon, .v-tab, .v-btn-group .v-btn) {
  border-radius: 10px;
  min-height: 42px;
}
.marco-suite .v-card-text {
  font-size: 15px;
  line-height: 1.45;
}
.marco-suite .v-selection-control .v-label,
.marco-suite .v-messages {
  opacity: 0.95;
}
.marco-suite .v-expansion-panel-title {
  font-size: 16px;
}
.marco-suite .original-link {
  display: block;
  color: #00534b;
  text-align: center;
  padding: 24px;
}
.v-theme--familia .v-card-title,
.v-theme--familia .v-label,
.v-theme--familia .v-btn__content {
  white-space: normal;
  overflow-wrap: anywhere;
}
.v-theme--familia .v-card-actions {
  flex-wrap: wrap;
}
@media (max-width: 640px) {
  .marco-nav {
    gap: 4px;
    justify-content: space-between;
  }
  .marco-nav button {
    font-size: 16px;
  }
  .marco-wrap {
    padding-left: 12px;
    padding-right: 12px;
  }
  .marco-suite .v-card-title {
    flex-wrap: wrap;
    row-gap: 6px;
    column-gap: 2px;
  }
  .marco-suite .v-card-text {
    padding-left: 13px;
    padding-right: 13px;
  }
  .marco-suite .v-card-actions {
    flex-wrap: wrap;
  }
  .marco-suite .v-slide-group__next,
  .marco-suite .v-slide-group__prev {
    min-width: 28px;
    flex-basis: 28px;
  }
  .marco-suite .v-card .v-btn__content {
    font-size: 14px;
  }
  .marco-suite .v-field input {
    font-size: 16px;
  }
}

.marco-suite .text-grey,
.marco-suite .text-medium-emphasis {
  color: #625e56 !important;
}
.marco-suite .v-messages__message {
  line-height: 1.35;
}
.marco-suite .edit-controls .processing-controls {
  width: 100%;
  min-width: 0;
}
.marco-suite .edit-controls .processing-controls .v-row {
  margin-inline: 0;
  width: 100%;
}
.marco-suite .edit-controls .processing-controls .v-col-12 {
  padding-inline: 0;
  min-width: 0;
}
.marco-suite .edit-controls .wrap-toggle {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.marco-suite .edit-controls .wrap-toggle .v-btn {
  padding-inline: 2px;
  min-width: 0;
  width: 100%;
}
.marco-suite .edit-controls .wrap-toggle .v-btn__content {
  white-space: normal;
}
.marco-suite .v-card .v-btn__content {
  line-height: 1.2;
}
@media (min-width: 650px) {
  .marco-suite .edit-controls .wrap-toggle {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
