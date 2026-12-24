<script setup>
import { ref, watch } from "vue";
import { useSettingsStore } from "../stores";
import { getCanvasContext } from "@aitjcize/epaper-image-convert";
import { extractColorBoxes, validateExtractedColors } from "../utils/paletteExtract";

const settingsStore = useSettingsStore();

const API_BASE = "";

// Calibration flow state
const calibrationStep = ref(0); // 0 = not started, 1-4 = steps
const loading = ref(false);
const statusMessage = ref("");
const statusType = ref("info");
const measuredPalette = ref(null);
const calibrationCanvas = ref(null);
const hasUploadedPhoto = ref(false);
const showResetDialog = ref(false);

const colorLabels = {
  black: "Negro",
  white: "Blanco",
  yellow: "Amarillo",
  red: "Rojo",
  blue: "Azul",
  green: "Verde",
};
const colorNames = Object.keys(colorLabels);

// Store original palette to restore on cancel
let originalPalette = null;

// Show the measured palette in the preview from the moment the review step
// opens (the colours are measured a step earlier), and each edit as it's made
watch(
  [measuredPalette, calibrationStep],
  ([newPalette, step]) => {
    if (newPalette && step === 4) {
      // Update settingsStore.palette to trigger preview update
      Object.assign(settingsStore.palette, newPalette);
    }
  },
  { deep: true }
);

function startCalibration() {
  // Save original palette to restore on cancel
  originalPalette = JSON.parse(JSON.stringify(settingsStore.palette));
  calibrationStep.value = 1;
  statusMessage.value = "";
  measuredPalette.value = null;
  hasUploadedPhoto.value = false;
}

function cancelCalibration() {
  // Restore original palette if we modified it during review
  if (originalPalette) {
    Object.assign(settingsStore.palette, originalPalette);
    originalPalette = null;
  }
  calibrationStep.value = 0;
  statusMessage.value = "";
  measuredPalette.value = null;
}

async function displayCalibrationPattern() {
  loading.value = true;
  statusMessage.value = "Enviando el patrón de calibración al marco…";
  statusType.value = "info";

  try {
    const response = await fetch(`${API_BASE}/api/calibration/display`, {
      method: "POST",
    });

    if (response.ok) {
      statusMessage.value = "Patrón de calibración enviado al marco.";
      statusType.value = "success";
      setTimeout(() => {
        calibrationStep.value = 2;
        statusMessage.value = "";
      }, 1500);
    } else {
      throw new Error("No se ha podido mostrar el patrón de calibración.");
    }
  } catch (error) {
    if (error.message.includes("Failed to fetch") || error.message.includes("NetworkError")) {
      statusMessage.value =
        "Conéctate al marco o pulsa «Ya lo veo» si el patrón ya está en la pantalla.";
    } else {
      statusMessage.value =
        error instanceof TypeError ? "No se ha podido conectar con el marco." : error.message;
    }
    statusType.value = "error";
  } finally {
    loading.value = false;
  }
}

function skipToPhotoStep() {
  calibrationStep.value = 2;
  statusMessage.value = "";
}

function proceedToUpload() {
  calibrationStep.value = 3;
  statusMessage.value = "";
}

async function onPhotoSelected(event) {
  const file = event.target.files[0];
  if (!file) return;

  loading.value = true;
  statusMessage.value = "Analizando la foto…";
  statusType.value = "info";

  try {
    const img = await loadImage(file);
    const canvas = calibrationCanvas.value;
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = getCanvasContext(canvas);
    ctx.drawImage(img, 0, 0);
    hasUploadedPhoto.value = true;

    // Extract color boxes
    const palette = extractColorBoxes(ctx, img.width, img.height);

    if (palette) {
      const validation = validateExtractedColors(palette);
      if (!validation.valid) {
        throw new Error(validation.message);
      }

      measuredPalette.value = palette;
      statusMessage.value = "Colores detectados.";
      statusType.value = "success";

      setTimeout(() => {
        calibrationStep.value = 4;
        statusMessage.value = "";
      }, 1000);
    } else {
      throw new Error("No se distinguen los colores. Comprueba que se vea bien toda la pantalla.");
    }
  } catch (error) {
    statusMessage.value =
      error instanceof TypeError ? "No se ha podido conectar con el marco." : error.message;
    statusType.value = "error";
  } finally {
    loading.value = false;
  }
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () =>
        reject(new Error("No se ha podido abrir la foto. Usa un archivo JPG o PNG."));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error("No se ha podido leer el archivo."));
    reader.readAsDataURL(file);
  });
}

async function saveCalibration() {
  if (!measuredPalette.value) return;

  loading.value = true;
  statusMessage.value = "Guardando la calibración…";
  statusType.value = "info";

  try {
    const response = await fetch(`${API_BASE}/api/settings/palette`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(measuredPalette.value),
    });

    if (response.ok) {
      statusMessage.value = "Calibración guardada.";
      statusType.value = "success";

      // Update store palette (already updated via watcher, but ensure it's set)
      Object.assign(settingsStore.palette, measuredPalette.value);

      // Clear original palette since we're saving the new one
      originalPalette = null;

      setTimeout(() => {
        calibrationStep.value = 0;
        statusMessage.value = "";
        measuredPalette.value = null;
      }, 1500);
    } else {
      throw new Error("No se ha podido guardar la calibración.");
    }
  } catch (error) {
    statusMessage.value =
      error instanceof TypeError ? "No se ha podido conectar con el marco." : error.message;
    statusType.value = "error";
  } finally {
    loading.value = false;
  }
}

async function resetPalette() {
  showResetDialog.value = true;
}

async function confirmResetPalette() {
  showResetDialog.value = false;
  loading.value = true;
  try {
    const response = await fetch(`${API_BASE}/api/settings/palette`, {
      method: "DELETE",
    });

    if (response.ok) {
      await settingsStore.loadPalette();
      statusMessage.value = "Se ha restaurado la paleta original.";
      statusType.value = "success";
      setTimeout(() => (statusMessage.value = ""), 2000);
    } else {
      throw new Error("No se ha podido restaurar la paleta.");
    }
  } catch (error) {
    statusMessage.value =
      error instanceof TypeError ? "No se ha podido conectar con el marco." : error.message;
    statusType.value = "error";
  } finally {
    loading.value = false;
  }
}

async function savePalette() {
  loading.value = true;
  statusMessage.value = "Guardando la paleta…";
  statusType.value = "info";

  try {
    const response = await fetch(`${API_BASE}/api/settings/palette`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settingsStore.palette),
    });

    if (response.ok) {
      statusMessage.value = "Paleta guardada.";
      statusType.value = "success";
      setTimeout(() => (statusMessage.value = ""), 2000);
    } else {
      throw new Error("No se ha podido guardar la paleta.");
    }
  } catch (error) {
    statusMessage.value =
      error instanceof TypeError ? "No se ha podido conectar con el marco." : error.message;
    statusType.value = "error";
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div>
    <v-dialog v-model="showResetDialog" max-width="400">
      <v-card>
        <v-card-title>¿Restaurar la paleta?</v-card-title>
        <v-card-text> Se perderán los ajustes de color personalizados. </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="showResetDialog = false"> Cancelar </v-btn>
          <v-btn color="error" @click="confirmResetPalette"> Restaurar </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-alert type="info" variant="tonal" class="mb-4">
      Calibra la paleta según los colores reales de tu pantalla E6 para reproducir las fotos con
      mayor fidelidad.
    </v-alert>

    <!-- Paleta actual Display -->
    <div v-if="calibrationStep === 0">
      <h3 class="text-subtitle-1 mb-4">Paleta actual</h3>

      <v-row>
        <v-col v-for="name in colorNames" :key="name" cols="6" md="4" lg="2">
          <v-card variant="outlined">
            <div
              class="color-swatch"
              :style="{
                backgroundColor: `rgb(${settingsStore.palette[name]?.r || 0}, ${settingsStore.palette[name]?.g || 0}, ${settingsStore.palette[name]?.b || 0})`,
              }"
            />
            <v-card-text class="pa-2">
              <div class="text-subtitle-2 text-capitalize mb-2">
                {{ colorLabels[name] }}
              </div>
              <v-text-field
                v-model.number="settingsStore.palette[name].r"
                label="R"
                type="number"
                density="compact"
                variant="outlined"
                :min="0"
                :max="255"
                class="mb-1"
              />
              <v-text-field
                v-model.number="settingsStore.palette[name].g"
                label="G"
                type="number"
                density="compact"
                variant="outlined"
                :min="0"
                :max="255"
                class="mb-1"
              />
              <v-text-field
                v-model.number="settingsStore.palette[name].b"
                label="B"
                type="number"
                density="compact"
                variant="outlined"
                :min="0"
                :max="255"
              />
            </v-card-text>
          </v-card>
        </v-col>
      </v-row>

      <v-alert v-if="statusMessage" :type="statusType" variant="tonal" class="mt-4">
        {{ statusMessage }}
      </v-alert>

      <div class="d-flex flex-wrap mt-4" style="gap: 8px">
        <v-btn color="primary" :loading="loading" @click="startCalibration">
          <v-icon icon="mdi-camera" start />
          Iniciar calibración
        </v-btn>
        <v-btn variant="outlined" :loading="loading" @click="savePalette">
          <v-icon icon="mdi-content-save" start />
          Guardar paleta
        </v-btn>
        <v-btn variant="text" color="error" :loading="loading" @click="resetPalette">
          Restaurar valores
        </v-btn>
      </div>
    </div>

    <!-- Calibration Flow -->
    <v-card v-else variant="outlined" class="mt-4">
      <v-card-text>
        <!-- Step 1: Display Pattern -->
        <div v-if="calibrationStep === 1">
          <h3 class="text-h6 mb-4">1. Muestra el patrón en el marco</h3>
          <p class="mb-4">
            Pulsa «Mostrar patrón» para ver seis recuadros de colores en la pantalla del marco.
          </p>

          <v-alert v-if="statusMessage" :type="statusType" variant="tonal" class="mb-4">
            {{ statusMessage }}
          </v-alert>

          <div class="d-flex flex-wrap" style="gap: 8px">
            <v-btn color="primary" :loading="loading" @click="displayCalibrationPattern">
              Mostrar patrón
            </v-btn>
            <v-btn variant="outlined" @click="skipToPhotoStep"> Ya lo veo </v-btn>
            <v-btn variant="text" @click="cancelCalibration"> Cancelar </v-btn>
          </div>
        </div>

        <!-- 2. Haz una foto -->
        <div v-if="calibrationStep === 2">
          <h3 class="text-h6 mb-4">2. Haz una foto</h3>
          <p class="mb-4">Fotografía la pantalla con el patrón de calibración.</p>

          <v-alert type="warning" variant="tonal" class="mb-4">
            <strong>Para obtener un buen resultado</strong>
            <ul class="mt-2">
              <li>Usa luz natural o una lámpara de luz de día (5500 K).</li>
              <li>Evita las sombras, los reflejos y los brillos.</li>
              <li>Encuadra toda la pantalla y los seis recuadros.</li>
              <li>Coloca el móvil en paralelo a la pantalla.</li>
            </ul>
          </v-alert>

          <v-card variant="outlined" class="mb-4 pa-3">
            <p class="text-subtitle-2 mb-2">Foto de ejemplo</p>
            <img
              :src="'/measurement_sample.jpg'"
              alt="Ejemplo de foto de calibración"
              class="sample-image"
            />
            <p class="text-caption text-grey mt-2">
              Recorta la foto para que solo se vea la pantalla con los seis recuadros de colores.
            </p>
          </v-card>

          <div class="d-flex flex-wrap" style="gap: 8px">
            <v-btn color="primary" @click="proceedToUpload"> Continuar </v-btn>
            <v-btn variant="text" @click="cancelCalibration"> Cancelar </v-btn>
          </div>
        </div>

        <!-- Step 3: Upload Photo -->
        <div v-if="calibrationStep === 3">
          <h3 class="text-h6 mb-4">3. Recorta y elige la foto</h3>
          <p class="mb-4">
            En el móvil, recorta la foto para que solo se vea la pantalla, sin los bordes ni el
            fondo. Después, elige la foto recortada.
          </p>

          <v-alert v-if="statusMessage" :type="statusType" variant="tonal" class="mb-4">
            <div style="white-space: pre-line">{{ statusMessage }}</div>
          </v-alert>

          <v-file-input
            accept="image/*"
            label="Foto de calibración"
            variant="outlined"
            prepend-icon="mdi-camera"
            :loading="loading"
            @change="onPhotoSelected"
          />

          <canvas
            v-show="hasUploadedPhoto"
            ref="calibrationCanvas"
            class="calibration-canvas mt-4"
          />

          <div class="d-flex flex-wrap mt-4" style="gap: 8px">
            <v-btn variant="text" @click="cancelCalibration"> Cancelar </v-btn>
          </div>
        </div>

        <!-- 4. Revisa y guarda los colores -->
        <div v-if="calibrationStep === 4">
          <h3 class="text-h6 mb-4">4. Revisa y guarda los colores</h3>
          <p class="mb-4">
            Revisa los colores detectados. Puedes ajustar los valores a mano antes de guardarlos.
          </p>

          <v-alert v-if="statusMessage" :type="statusType" variant="tonal" class="mb-4">
            {{ statusMessage }}
          </v-alert>

          <v-row v-if="measuredPalette">
            <v-col v-for="name in colorNames" :key="name" cols="6" md="4" lg="2">
              <v-card variant="outlined">
                <div
                  class="color-swatch"
                  :style="{
                    backgroundColor: `rgb(${measuredPalette[name].r}, ${measuredPalette[name].g}, ${measuredPalette[name].b})`,
                  }"
                />
                <v-card-text class="pa-2">
                  <div class="text-subtitle-2 text-capitalize mb-2">
                    {{ colorLabels[name] }}
                  </div>
                  <v-text-field
                    v-model.number="measuredPalette[name].r"
                    label="R"
                    type="number"
                    density="compact"
                    variant="outlined"
                    :min="0"
                    :max="255"
                    class="mb-1"
                  />
                  <v-text-field
                    v-model.number="measuredPalette[name].g"
                    label="G"
                    type="number"
                    density="compact"
                    variant="outlined"
                    :min="0"
                    :max="255"
                    class="mb-1"
                  />
                  <v-text-field
                    v-model.number="measuredPalette[name].b"
                    label="B"
                    type="number"
                    density="compact"
                    variant="outlined"
                    :min="0"
                    :max="255"
                  />
                </v-card-text>
              </v-card>
            </v-col>
          </v-row>

          <div class="d-flex flex-wrap mt-4" style="gap: 8px">
            <v-btn color="primary" :loading="loading" @click="saveCalibration">
              Guardar calibración
            </v-btn>
            <v-btn variant="text" @click="cancelCalibration"> Cancelar </v-btn>
          </div>
        </div>
      </v-card-text>
    </v-card>
  </div>
</template>

<style scoped>
.color-swatch {
  height: 60px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.12);
}

.calibration-canvas {
  max-width: 100%;
  border: 1px solid #ddd;
  border-radius: 4px;
}

.sample-image {
  max-width: 100%;
  max-height: 300px;
  border: 1px solid #ddd;
  border-radius: 4px;
}
.v-btn {
  min-height: 44px;
  text-transform: none;
  letter-spacing: normal;
}
ul {
  padding-inline-start: 1.2em;
}
</style>
