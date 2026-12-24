<script setup>
import { ref, computed } from "vue";
import { useAppStore } from "../stores";
import { copyText } from "../utils/clipboard";

const appStore = useAppStore();
const crash = computed(() => appStore.systemInfo.last_crash || null);

// The time is when the next boot found the dump, which follows the crash
// within seconds.
const detected = computed(() =>
  crash.value.time
    ? new Date(crash.value.time * 1000).toLocaleString("es-ES")
    : "Sin fecha. El reloj del marco no estaba en hora."
);

const firmware = computed(() => {
  const { firmware: version, elf_sha256: sha } = crash.value;
  const name = version || "Versión desconocida";
  return sha ? `${name} (ELF ${sha})` : name;
});

const trace = computed(() => {
  const { task, pc, backtrace, backtrace_corrupted: corrupted } = crash.value;
  const bt = (backtrace || []).join(" ") + (corrupted ? " (datos dañados)" : "");
  return `Tarea ${task}\nPC    ${pc}\nTraza ${bt}`;
});

const crashNames = new Map([
  ["Unknown reason", "Causa desconocida"],
  ["Unhandled debug exception", "Excepción de depuración no controlada"],
  ["Double exception", "Doble excepción"],
  ["Unhandled kernel exception", "Excepción del núcleo no controlada"],
  ["Coprocessor exception", "Excepción del coprocesador"],
  ["Interrupt wdt timeout on CPU0", "Se ha agotado el tiempo de respuesta de la CPU 0"],
  ["Interrupt wdt timeout on CPU1", "Se ha agotado el tiempo de respuesta de la CPU 1"],
  ["Cache error", "Error de caché"],
]);

const copyState = ref("");
let copyTimer = null;

async function copyReport() {
  try {
    await copyText(crash.value.summary);
    copyState.value = "copied";
  } catch (error) {
    console.error("No se ha podido copiar el informe del fallo.", error);
    copyState.value = "failed";
  }
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => (copyState.value = ""), 3000);
}

const clearing = ref(false);
const clearFailed = ref(false);

async function clearCrash() {
  clearing.value = true;
  clearFailed.value = false;
  try {
    const response = await fetch("/api/crash/clear", { method: "POST" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    appStore.systemInfo.last_crash = null;
  } catch (error) {
    console.error("No se ha podido borrar el informe del fallo.", error);
    clearFailed.value = true;
  } finally {
    clearing.value = false;
  }
}
</script>

<template>
  <div v-if="crash">
    <div class="text-subtitle-1 mb-4">Último fallo</div>
    <div class="text-body-2 mb-1"><strong>Fecha y hora</strong> {{ detected }}</div>
    <div class="text-body-2 mb-1"><strong>Firmware</strong> {{ firmware }}</div>
    <div class="text-body-2 mb-3">
      <strong>Motivo</strong> {{ crashNames.get(crash.reason) || crash.reason }}
    </div>
    <pre class="crash-trace mb-3">{{ trace }}</pre>
    <div class="text-body-2 text-medium-emphasis mb-3">
      Si comunicas el fallo, adjunta una copia del informe. Después puedes borrarlo del marco.
    </div>
    <v-btn variant="outlined" class="mr-2" @click="copyReport">
      <v-icon start>{{ copyState === "copied" ? "mdi-check" : "mdi-content-copy" }}</v-icon>
      {{ copyState === "copied" ? "Copiado" : "Copiar informe" }}
    </v-btn>
    <v-btn variant="outlined" :loading="clearing" @click="clearCrash">
      <v-icon start>mdi-delete</v-icon>
      Borrar
    </v-btn>
    <v-alert
      v-if="copyState === 'failed' || clearFailed"
      type="error"
      variant="tonal"
      density="compact"
      class="mt-3"
    >
      {{
        clearFailed
          ? "No se ha podido borrar el informe."
          : "No se ha podido copiar el informe. Selecciona los datos de arriba y cópialos a mano."
      }}
    </v-alert>
    <v-divider class="my-6" />
  </div>
</template>

<style scoped>
.crash-trace {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.85rem;
  white-space: pre-wrap;
  word-break: break-all;
  padding: 8px 12px;
  border-radius: 4px;
  background: rgba(var(--v-theme-on-surface), 0.05);
}
</style>
