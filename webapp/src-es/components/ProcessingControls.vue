<script setup>
import { computed } from "vue";
import { getDitherOptions, getPresetOptions } from "@aitjcize/epaper-image-convert";
import { useAppStore } from "../stores";

const appStore = useAppStore();

const props = defineProps({
  editor: Boolean,
  params: {
    type: Object,
    required: true,
  },
  preset: {
    type: String,
    default: "custom",
  },
});

const emit = defineEmits(["update:params", "update:preset", "preset-change"]);

const presetLabels = {
  balanced: {
    title: "Equilibrado",
    description:
      "Suaviza las luces intensas para conservar los detalles. Funciona bien con la mayoría de las fotos.",
  },
  dynamic: {
    title: "Dinámico",
    description: "Da más luz a la foto. Las zonas claras pueden perder detalle.",
  },
  vivid: { title: "Vivo", description: "Realza los colores de las fotos y las ilustraciones." },
  soft: { title: "Suave", description: "Suaviza las transiciones entre tonos." },
  grayscale: {
    title: "Blanco y negro",
    description: "Usa el espacio de color LAB para las fotos en blanco y negro.",
  },
};
const presetOptions = [
  ...getPresetOptions().map((p) => ({ ...p, ...presetLabels[p.value] })),
  { value: "custom", title: "Manual", description: "Ajusta los valores a tu gusto." },
];

const ditherOptions = getDitherOptions();

const toneModeOptions = [
  { title: "Contraste", value: "contrast" },
  { title: "Curva en S", value: "scurve" },
];

const colorMethodOptions = [
  { title: "RGB", value: "rgb" },
  { title: "LAB", value: "lab" },
];

const scaleModeOptions = [
  { title: "Rellenar y recortar", value: "cover" },
  { title: "Foto entera", value: "fit" },
];

const backgroundColorOptions = [
  { title: "Blanco", value: "white" },
  { title: "Negro", value: "black" },
];

const isScurveMode = computed(() => props.params.toneMode === "scurve");

function onPresetChange(value) {
  emit("update:preset", value);
  emit("preset-change", value);
}

function updateParam(key, value) {
  emit("update:params", { ...props.params, [key]: value });
}
</script>

<template>
  <div class="processing-controls">
    <!-- Preset Selection -->
    <v-row>
      <v-col cols="12">
        <v-card variant="outlined" class="mb-6">
          <v-card-subtitle class="pt-3"> Estilo de la foto </v-card-subtitle>
          <v-card-text>
            <v-btn-toggle
              :model-value="preset"
              mandatory
              color="primary"
              variant="outlined"
              class="wrap-toggle"
              @update:model-value="onPresetChange"
            >
              <v-btn v-for="p in presetOptions" :key="p.value" :value="p.value">
                {{ p.title }}
              </v-btn>
            </v-btn-toggle>
            <p class="mt-2 text-body-2">
              {{ presetOptions.find((p) => p.value === preset)?.description }}
            </p>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- Layout: scale mode first; background only matters in fit mode -->
    <v-row v-if="!editor">
      <v-col cols="12" md="4">
        <v-select
          :model-value="params.scaleMode || 'cover'"
          :items="scaleModeOptions"
          item-title="title"
          item-value="value"
          label="Encuadre"
          variant="outlined"
          density="compact"
          @update:model-value="updateParam('scaleMode', $event)"
        />
      </v-col>

      <v-col v-if="(params.scaleMode || 'cover') === 'fit'" cols="12" md="4">
        <v-select
          :model-value="params.backgroundColor || 'white'"
          :items="backgroundColorOptions"
          item-title="title"
          item-value="value"
          label="Color de fondo"
          variant="outlined"
          density="compact"
          @update:model-value="updateParam('backgroundColor', $event)"
        />
      </v-col>
    </v-row>

    <v-row>
      <!-- Dither Algorithm -->
      <v-col cols="12" md="4">
        <v-select
          :model-value="params.ditherAlgorithm"
          :items="ditherOptions"
          item-title="title"
          item-value="value"
          label="Algoritmo de tramado"
          variant="outlined"
          density="compact"
          @update:model-value="updateParam('ditherAlgorithm', $event)"
        />
      </v-col>

      <v-col cols="12" md="4">
        <v-select
          :model-value="params.colorMethod"
          :items="colorMethodOptions"
          item-title="title"
          item-value="value"
          label="Ajuste de color"
          variant="outlined"
          density="compact"
          @update:model-value="updateParam('colorMethod', $event)"
        />
      </v-col>
    </v-row>

    <v-row>
      <!-- Exposure -->
      <v-col cols="12" md="4">
        <v-slider
          :model-value="params.exposure"
          :min="0.5"
          :max="2.0"
          :step="0.01"
          label="Exposición"
          thumb-label
          color="primary"
          class="proc-slider"
          @update:model-value="updateParam('exposure', $event)"
        >
          <template #append>
            <span class="text-body-2">{{ params.exposure.toFixed(2).replace(".", ",") }}</span>
          </template>
        </v-slider>
      </v-col>

      <!-- Saturation (hidden on grayscale panels) -->
      <v-col v-if="!appStore.isGrayscale" cols="12" md="4">
        <v-slider
          :model-value="params.saturation"
          :min="0.5"
          :max="2.0"
          :step="0.01"
          label="Saturación"
          thumb-label
          color="primary"
          class="proc-slider"
          @update:model-value="updateParam('saturation', $event)"
        >
          <template #append>
            <span class="text-body-2">{{ params.saturation.toFixed(2).replace(".", ",") }}</span>
          </template>
        </v-slider>
      </v-col>

      <!-- Compress Dynamic Range -->
      <v-col cols="12" md="4">
        <v-checkbox
          :model-value="params.compressDynamicRange"
          label="Comprimir el rango dinámico"
          hint="Adapta el brillo al tono de blanco de la pantalla."
          persistent-hint
          color="primary"
          density="compact"
          @update:model-value="updateParam('compressDynamicRange', $event)"
        />
      </v-col>
    </v-row>

    <!-- Tone Mode -->
    <v-row>
      <v-col cols="12" md="4">
        <v-select
          :model-value="params.toneMode"
          :items="toneModeOptions"
          item-title="title"
          item-value="value"
          label="Ajuste de tonos"
          variant="outlined"
          density="compact"
          @update:model-value="updateParam('toneMode', $event)"
        />
      </v-col>

      <!-- Contrast (for contrast mode) -->
      <v-col v-if="!isScurveMode" cols="12" md="4">
        <v-slider
          :model-value="params.contrast"
          :min="0.5"
          :max="2.0"
          :step="0.01"
          label="Contraste"
          thumb-label
          color="primary"
          class="proc-slider"
          @update:model-value="updateParam('contrast', $event)"
        >
          <template #append>
            <span class="text-body-2">{{ params.contrast.toFixed(2).replace(".", ",") }}</span>
          </template>
        </v-slider>
      </v-col>
    </v-row>

    <!-- S-Curve Controls -->
    <v-expand-transition>
      <v-card v-if="isScurveMode" variant="tonal" class="mt-4">
        <v-card-subtitle class="pt-3"> Ajustes de la curva en S </v-card-subtitle>
        <v-card-text>
          <v-row>
            <v-col cols="12" md="6">
              <v-slider
                :model-value="params.strength"
                :min="0"
                :max="1"
                :step="0.01"
                label="Intensidad"
                thumb-label
                color="primary"
                @update:model-value="updateParam('strength', $event)"
              >
                <template #append>
                  <span class="text-body-2">{{
                    params.strength.toFixed(2).replace(".", ",")
                  }}</span>
                </template>
              </v-slider>
            </v-col>

            <v-col cols="12" md="6">
              <v-slider
                :model-value="params.shadowBoost"
                :min="-1"
                :max="1"
                :step="0.01"
                label="Realce de sombras"
                thumb-label
                color="primary"
                @update:model-value="updateParam('shadowBoost', $event)"
              >
                <template #append>
                  <span class="text-body-2">{{
                    params.shadowBoost.toFixed(2).replace(".", ",")
                  }}</span>
                </template>
              </v-slider>
            </v-col>

            <v-col cols="12" md="6">
              <v-slider
                :model-value="params.highlightCompress"
                :min="0.5"
                :max="5"
                :step="0.01"
                label="Compresión de luces"
                thumb-label
                color="primary"
                @update:model-value="updateParam('highlightCompress', $event)"
              >
                <template #append>
                  <span class="text-body-2">{{
                    params.highlightCompress.toFixed(2).replace(".", ",")
                  }}</span>
                </template>
              </v-slider>
            </v-col>

            <v-col cols="12" md="6">
              <v-slider
                :model-value="params.midpoint"
                :min="0.3"
                :max="0.7"
                :step="0.01"
                label="Punto medio"
                thumb-label
                color="primary"
                @update:model-value="updateParam('midpoint', $event)"
              >
                <template #append>
                  <span class="text-body-2">{{
                    params.midpoint.toFixed(2).replace(".", ",")
                  }}</span>
                </template>
              </v-slider>
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>
    </v-expand-transition>
  </div>
</template>

<style scoped>
/* Button groups wrap onto more rows on a narrow screen, each row full height */
.wrap-toggle {
  flex-wrap: wrap;
  height: auto !important;
}
.wrap-toggle :deep(.v-btn) {
  height: 48px !important;
  text-transform: none;
  letter-spacing: normal;
  flex: 1 1 auto;
}
/* One label width, so the sliders' tracks line up */
.proc-slider :deep(.v-input__prepend) {
  min-width: 84px;
}
.processing-controls {
  container-type: inline-size;
}
@container (max-width: 700px) {
  .processing-controls :deep(.v-col-12) {
    flex-basis: 100%;
    max-width: 100%;
  }
  .processing-controls :deep(.v-slider .v-label) {
    white-space: normal;
    max-width: 100px;
    line-height: 1.2;
  }
}
</style>
