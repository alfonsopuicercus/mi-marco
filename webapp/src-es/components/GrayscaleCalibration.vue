<script setup>
import { ref, onMounted, onUnmounted, watch } from "vue";
import { useAppStore, useSettingsStore } from "../stores";

const appStore = useAppStore();
const settingsStore = useSettingsStore();

const saving = ref(false);
const displaying = ref(false);
const snackbar = ref(false);
const snackbarText = ref("");
const snackbarColor = ref("success");

// Local field models. The firmware stores Y as a float32, so a saved value
// round-trips with noise (0.90 -> 0.899999976...); round for display so the
// inputs read cleanly. 3 digits, since black_y is ~0.009.
const blackY = ref(0.009);
const whiteY = ref(0.65);
const gamma = ref(1.42);
const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

function applyToStore() {
  settingsStore.palette.black_y = round3(blackY.value);
  settingsStore.palette.white_y = round3(whiteY.value);
  settingsStore.palette.gamma = round3(gamma.value);
}

// Push edits into the store (which drives the live preview + tone curve) only
// after the user pauses, so the panel re-renders once instead of per keystroke.
let writeTimer = null;
watch([blackY, whiteY, gamma], () => {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(applyToStore, 500);
});

onMounted(async () => {
  await settingsStore.loadPalette();
  blackY.value = round3(
    typeof settingsStore.palette.black_y === "number" ? settingsStore.palette.black_y : 0.009
  );
  whiteY.value = round3(
    typeof settingsStore.palette.white_y === "number" ? settingsStore.palette.white_y : 0.65
  );
  gamma.value = round3(
    typeof settingsStore.palette.gamma === "number" ? settingsStore.palette.gamma : 1.42
  );
});

onUnmounted(() => {
  if (writeTimer) clearTimeout(writeTimer);
});

function showSnackbar(text, color) {
  snackbarText.value = text;
  snackbarColor.value = color;
  snackbar.value = true;
}

async function save() {
  // Flush any pending debounced edit before saving.
  if (writeTimer) clearTimeout(writeTimer);
  applyToStore();
  saving.value = true;
  try {
    const ok = await settingsStore.savePalette();
    if (ok) {
      showSnackbar("Calibración guardada.", "success");
    } else {
      showSnackbar("No se ha podido guardar la calibración.", "error");
    }
  } catch (_error) {
    showSnackbar("No se ha podido guardar la calibración.", "error");
  } finally {
    saving.value = false;
  }
}

// Show the raw gray step wedge on the panel (the grayscale analog of the
// Spectra E6 calibration swatches). This is the panel's true per-level response
// to compare the on-screen preview against while tuning the values above.
async function displayCalibration() {
  displaying.value = true;
  try {
    const response = await fetch("/api/calibration/display", { method: "POST" });
    if (response.ok) {
      showSnackbar("Escala de grises enviada al marco.", "success");
    } else {
      showSnackbar("No se ha podido mostrar la escala de grises.", "error");
    }
  } catch (_error) {
    showSnackbar("No se ha podido mostrar la escala de grises.", "error");
  } finally {
    displaying.value = false;
  }
}
</script>

<template>
  <div>
    <v-alert type="info" variant="tonal" class="mb-4">
      Ajusta la luminancia relativa del negro y el blanco de la pantalla. Estos valores (Y, de 0 a
      1) determinan el tramado de los grises y la compresión del rango dinámico.
    </v-alert>

    <p class="text-body-2 mb-4">
      Con la <strong>luminancia del negro a 0</strong>, las sombras quedan en negro puro y aumenta
      el contraste. Si la acercas al negro real del marco, la vista previa será más fiel. Pulsa
      <strong>Ver escala de grises</strong> para ver los {{ appStore.grayLevels }} tonos del marco.
      Ajusta la <strong>gamma</strong> hasta que los tonos medios coincidan con la vista previa. El
      blanco y el negro se mantienen.
    </p>

    <v-row>
      <v-col cols="12" md="6">
        <v-text-field
          v-model.number="blackY"
          label="Luminancia del negro (Y)"
          type="number"
          :min="0"
          :max="1"
          :step="0.001"
          variant="outlined"
          hint="Valor medido del negro (0–1). Con 0, las sombras quedan en negro puro."
          persistent-hint
        />
      </v-col>
      <v-col cols="12" md="6">
        <v-text-field
          v-model.number="whiteY"
          label="Luminancia del blanco (Y)"
          type="number"
          :min="0"
          :max="1"
          :step="0.01"
          variant="outlined"
          hint="Valor medido del blanco (0–1). Por defecto, 0,65."
          persistent-hint
        />
      </v-col>
      <v-col cols="12" md="6">
        <v-text-field
          v-model.number="gamma"
          label="Gamma de los tonos medios"
          type="number"
          :min="0.2"
          :max="4"
          :step="0.05"
          variant="outlined"
          hint="El valor 1 es neutro. Un valor mayor oscurece los tonos medios. Por defecto, 1,42."
          persistent-hint
        />
      </v-col>
    </v-row>

    <div class="d-flex flex-wrap mt-4" style="gap: 8px">
      <v-btn color="primary" :loading="saving" @click="save">
        <v-icon icon="mdi-content-save" start />
        Guardar calibración
      </v-btn>
      <v-btn variant="outlined" :loading="displaying" @click="displayCalibration">
        <v-icon icon="mdi-gradient-horizontal" start />
        Ver escala de grises
      </v-btn>
    </div>

    <v-snackbar v-model="snackbar" :color="snackbarColor" timeout="3000">
      {{ snackbarText }}
    </v-snackbar>
  </div>
</template>

<style scoped>
.v-btn {
  min-height: 44px;
  text-transform: none;
  letter-spacing: normal;
}
</style>
