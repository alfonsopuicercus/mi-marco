<script setup>
import { ref, computed, watch, onUnmounted } from "vue";
import { useAppStore, useSettingsStore } from "../stores";

// The panel a driver board drives, on a board that takes more than one (the
// XIAO EE03, EE04). The frame restarts to bring a new one up.
const appStore = useAppStore();
const settingsStore = useSettingsStore();

// How long the page waits for the frame to come back, and how often it asks
const RESTART_TIMEOUT_MS = 90_000;
const POLL_MS = 3_000;

const selected = ref(appStore.systemInfo.panel);
watch(
  () => appStore.systemInfo.panel,
  (id) => {
    selected.value = id;
  }
);

function panelLabel(label) {
  return label
    .replace(/(\d+)\.(\d+)"/, "$1,$2″")
    .replace("black and white", "en blanco y negro")
    .replace("4-level gray", "con 4 tonos de gris")
    .replace(/(\d+)x(\d+)/, "$1 × $2");
}

const items = computed(() =>
  appStore.panels.map((p) => ({
    value: p.id,
    title: p.connector
      ? `${panelLabel(p.label)}, ${p.connector.replace("-pin", " pines")}`
      : panelLabel(p.label),
  }))
);
const hasConnectors = computed(() => appStore.panels.some((p) => p.connector));
const changed = computed(() => selected.value && selected.value !== appStore.systemInfo.panel);

// "", "saving", "restarting", "done", "slow" or "error"
const state = ref("");
const error = ref("");
let pollTimer = null;
let deadline = 0;

function labelOf(id) {
  return panelLabel(appStore.panels.find((p) => p.id === id)?.label || id || "");
}

async function poll(id) {
  try {
    const response = await fetch("/api/system-info");
    if (response.ok) {
      const info = await response.json();
      if (info.panel === id) {
        appStore.systemInfo = info;
        // The palette and the processing defaults follow the panel's color
        // model: a gray panel's calibration is no 6-ink palette
        await Promise.all([settingsStore.loadPalette(), settingsStore.loadSettings()]);
        state.value = "done";
        return;
      }
    }
  } catch {
    // still restarting
  }
  if (Date.now() >= deadline) {
    state.value = "slow";
    return;
  }
  pollTimer = setTimeout(() => poll(id), POLL_MS);
}

async function apply() {
  const id = selected.value;
  state.value = "saving";
  error.value = "";
  try {
    const response = await fetch("/api/panel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ panel: id }),
    });
    if (!response.ok) {
      const reason = await response.text();
      error.value =
        reason === "Missing panel"
          ? "Elige una pantalla."
          : reason === "Unknown panel"
            ? "La placa no reconoce esta pantalla."
            : `HTTP ${response.status}`;
      state.value = "error";
      return;
    }
    const data = await response.json().catch(() => ({}));
    if (!data.restart) {
      state.value = "done";
      return;
    }
    state.value = "restarting";
    deadline = Date.now() + RESTART_TIMEOUT_MS;
    pollTimer = setTimeout(() => poll(id), POLL_MS);
  } catch (e) {
    error.value = e instanceof TypeError ? "Comprueba la conexión con el marco." : e.message;
    state.value = "error";
  }
}

onUnmounted(() => clearTimeout(pollTimer));
</script>

<template>
  <v-row v-if="appStore.panels.length > 1">
    <v-col cols="12" md="6">
      <v-select
        v-model="selected"
        :items="items"
        label="Pantalla"
        variant="outlined"
        :disabled="state === 'saving' || state === 'restarting'"
        hint="Selecciona la pantalla conectada a la placa. El marco se reiniciará si la cambias."
        persistent-hint
      />
    </v-col>
    <v-col cols="12" md="6" class="d-flex flex-column justify-center ga-2">
      <v-btn
        color="primary"
        variant="tonal"
        :disabled="!changed || state === 'restarting'"
        :loading="state === 'saving'"
        style="align-self: flex-start"
        @click="apply"
      >
        Reiniciar con esta pantalla
      </v-btn>
      <span v-if="hasConnectors && changed" class="text-caption text-medium-emphasis">
        Antes de reiniciar, comprueba que el puente de la placa coincide con el conector de la
        pantalla. Desconecta la alimentación antes de mover el puente.
      </span>
      <span v-if="state === 'restarting'" class="text-caption">
        Reiniciando para usar la pantalla {{ labelOf(selected) }}…
      </span>
      <span v-else-if="state === 'done'" class="text-caption text-success">
        El marco está usando la pantalla {{ labelOf(appStore.systemInfo.panel) }}.
      </span>
      <span v-else-if="state === 'slow'" class="text-caption text-warning">
        El marco aún no responde. Vuelve a cargar esta página cuando se haya reiniciado.
      </span>
      <span v-else-if="state === 'error'" class="text-caption text-error">
        No se ha podido cambiar la pantalla. {{ error }}
      </span>
    </v-col>
  </v-row>
</template>
