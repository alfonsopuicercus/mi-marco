<script setup>
import { ref, watch, onMounted, onUnmounted } from "vue";
import { cleanOriginal, proofImage } from "../utils/panelPreview";
import { readRecipe, restoreManual } from "../utils/editRecipe";
import ToneCurve from "./ToneCurve.vue";
import { IDENTITY, rotated, mirrored, orientCanvas } from "../utils/orientation";
import { useAppStore, useSettingsStore } from "../stores";

const props = defineProps({
  imageFile: {
    type: File,
    default: null,
  },
  editRecipe: { type: Object, default: null },
  params: {
    type: Object,
    required: true,
  },
  palette: {
    type: Object,
    default: null,
  },
  // CSS selector to teleport the Tone Curve card into (e.g. the controls column
  // in wide-edit mode). null keeps it inline below the preview.
  toneCurveTeleport: {
    type: String,
    default: null,
  },
});

const emit = defineEmits(["processed", "error"]);
const appStore = useAppStore();
const settingsStore = useSettingsStore();

// Canvas refs
const originalCanvasRef = ref(null);
const processedCanvasRef = ref(null);

// State
const processing = ref(false);
const sliderPosition = ref(45);
const isDragging = ref(false);

// Scale mode state
const scaleMode = ref("cover");

// Follow edits to the configured defaults live (e.g. the settings controls
// on the same page); a per-image override is simply replaced by the newer
// default the user just chose
watch(
  [() => props.params?.scaleMode, () => props.params?.backgroundColor],
  ([mode, bg], [oldMode, oldBg]) => {
    if (mode && mode !== oldMode) scaleMode.value = mode;
    if (bg && bg !== oldBg) bgColorMode.value = bg;
  }
);

// Background color for uncovered areas (fit/custom modes)
// Uses perceived palette colors so dithering maps them cleanly.
const bgColorMode = ref("white"); // "black" | "white"

function getBgFillColor() {
  const p = effectivePalette.value;
  if (!p) return bgColorMode.value === "white" ? "#FFFFFF" : "#000000";
  const c = p[bgColorMode.value];
  return "#" + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

// Custom mode state
const customZoom = ref(1);
const customPanX = ref(0);
const customPanY = ref(0);
const isPanning = ref(false);
let panStartX = 0;
let panStartY = 0;
let panStartImgX = 0;
let panStartImgY = 0;

// Rotate / mirror chosen for this picture; reset when a new one is loaded
const transform = ref({ ...IDENTITY });

// Source canvas for reprocessing: the decoded picture with `transform` applied
let decodedCanvas = null;
let sourceCanvas = null;
let imageProcessor = null;
let isReady = ref(false);

// Grayscale palette of the panel's levels (16, or 4 on a 4-gray panel) built
// from the device's measured luminance endpoints (Y of black/white from
// /api/settings/palette), so the preview matches the panel. Falls back to the
// package defaults when the device hasn't reported.
function grayscalePalette() {
  return imageProcessor.makeGrayscale({
    levels: appStore.grayLevels,
    blackY: settingsStore.palette?.black_y ?? 0.009,
    whiteY: settingsStore.palette?.white_y ?? 0.65,
    gamma: settingsStore.palette?.gamma ?? 1.42,
  });
}

// The palette the preview dithers with, and the upload must dither with too:
// for colour panels SPECTRA6 with the device's calibrated perceived colours.
// Always a new object -- the library's SPECTRA6 constant is shared and is
// never mutated. Null until the library has loaded.
function currentPalette() {
  if (!imageProcessor) return null;
  if (appStore.isGrayscale) return grayscalePalette();
  if (props.palette && Object.keys(props.palette).length > 0) {
    return { ...imageProcessor.SPECTRA6, perceived: props.palette };
  }
  return imageProcessor.SPECTRA6;
}

// Debounce timer for processing during pan/zoom
let processDebounceTimer = null;

// Reactive palette for ToneCurve (will be set after imageProcessor loads)
const effectivePalette = ref(null);

// Histogram data for ToneCurve (256 bins for luminance values 0-255)
const histogram = ref(null);

// Calculate luminance histogram from source canvas
function calculateHistogram(canvas) {
  if (!canvas) return null;

  const ctx = canvas.getContext("2d");
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;

  const bins = new Array(256).fill(0);
  const step = Math.max(1, Math.floor(data.length / 4 / 100000));

  for (let i = 0; i < data.length; i += 4 * step) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const luminance = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    bins[Math.min(255, Math.max(0, luminance))]++;
  }

  const maxBin = Math.max(...bins);
  if (maxBin > 0) {
    for (let i = 0; i < bins.length; i++) {
      bins[i] = bins[i] / maxBin;
    }
  }

  return bins;
}

// Get frame dimensions based on device orientation config.
// The preview shows what the user sees on the physical device.
function getFrameDimensions() {
  let frameWidth = appStore.systemInfo.width || 800;
  let frameHeight = appStore.systemInfo.height || 480;
  // Use the saved/applied orientation, not the live dropdown, so the preview
  // only re-lays-out when the user saves the settings.
  const orientation = settingsStore.appliedOrientation;

  if (orientation === "portrait" && frameWidth > frameHeight) {
    [frameWidth, frameHeight] = [frameHeight, frameWidth];
  } else if (orientation === "landscape" && frameWidth < frameHeight) {
    [frameWidth, frameHeight] = [frameHeight, frameWidth];
  }

  return { frameWidth, frameHeight };
}

// Initialize custom mode pan/zoom to match cover position
function initCustomMode() {
  if (!sourceCanvas) return;

  const { frameWidth, frameHeight } = getFrameDimensions();
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const fitScale = Math.min(frameWidth / srcW, frameHeight / srcH);

  customZoom.value = fitScale;
  customPanX.value = (frameWidth - srcW * fitScale) / 2;
  customPanY.value = (frameHeight - srcH * fitScale) / 2;
}

// Get the visual-to-canvas coordinate scale from DOM
function getPreviewScale() {
  if (!originalCanvasRef.value) return 1;
  const rect = originalCanvasRef.value.getBoundingClientRect();
  if (rect.width === 0) return 1;
  return rect.width / originalCanvasRef.value.width;
}

// Quick canvas redraw during pan/zoom (no processing, immediate feedback)
function quickFrameUpdate() {
  if (!sourceCanvas || !originalCanvasRef.value || !processedCanvasRef.value) return;

  const width = originalCanvasRef.value.width;
  const height = originalCanvasRef.value.height;
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const w = srcW * customZoom.value;
  const h = srcH * customZoom.value;

  for (const canvasRef of [originalCanvasRef, processedCanvasRef]) {
    const ctx = canvasRef.value.getContext("2d");
    ctx.fillStyle = getBgFillColor();
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(sourceCanvas, customPanX.value, customPanY.value, w, h);
  }
}

// Debounced full processing update
function debouncedUpdatePreview() {
  if (processDebounceTimer) clearTimeout(processDebounceTimer);
  processDebounceTimer = setTimeout(() => {
    updatePreview();
  }, 300);
}

onMounted(async () => {
  try {
    imageProcessor = await import("@aitjcize/epaper-image-convert");
    isReady.value = true;

    effectivePalette.value = appStore.isGrayscale
      ? grayscalePalette().perceived
      : props.palette || imageProcessor.SPECTRA6.perceived;

    if (props.imageFile) {
      await loadAndProcessImage(props.imageFile);
    }
  } catch (error) {
    console.error("No se ha podido cargar el editor.", error);
  }
});

// Watch for image file changes
watch(
  () => props.imageFile,
  async (file) => {
    if (file && isReady.value) {
      await loadAndProcessImage(file);
    }
  }
);

// Watch for parameter changes - reprocess without reloading image. Debounced so
// dragging a slider at full panel resolution doesn't reprocess on every tick
// (laggy); the preview updates once the value settles (on release).
watch(
  () => props.params,
  () => {
    if (sourceCanvas && isReady.value) {
      debouncedUpdatePreview();
    }
  },
  { deep: true }
);

// Watch for palette changes - reprocess and update ToneCurve. For grayscale the
// prop is the device calibration ({black_y, white_y} in the store), so rebuild
// the perceived ramp via grayscalePalette() rather than using the raw object,
// which has no perceived black/white for the ToneCurve + CDR to read. (This also
// makes calibration edits flow into the preview, since the prop IS the store.)
watch(
  () => props.palette,
  async () => {
    if (!isReady.value) return;
    effectivePalette.value = appStore.isGrayscale
      ? grayscalePalette().perceived
      : props.palette || imageProcessor.SPECTRA6.perceived;
    if (sourceCanvas) await updatePreview();
  },
  { deep: true }
);

// Watch for background color changes
watch(
  bgColorMode,
  () => {
    if (sourceCanvas && isReady.value) updatePreview();
  },
  { flush: "sync" }
);

// Watch the saved/applied orientation (updated only when the user saves) - the
// frame dimensions swap, so re-lay-out and reprocess the current image.
watch(
  () => settingsStore.appliedOrientation,
  async () => {
    if (sourceCanvas && isReady.value) {
      await updatePreview();
    }
  }
);

// Watch for scale mode changes
watch(
  scaleMode,
  (newMode) => {
    if (!sourceCanvas || !isReady.value) return;
    if (newMode === "custom") initCustomMode();
    updatePreview();
  },
  { flush: "sync" }
);

// Rotate (quarter turns, positive = clockwise) or mirror the picture, then
// lay it out again. A turn may swap the picture's width and height, so the
// custom pan/zoom starts over; a mirror keeps it and swaps the side margins.
async function rotate(quarterTurns) {
  transform.value = rotated(transform.value, quarterTurns);
  await applyTransform(initCustomMode);
}

async function mirror() {
  transform.value = mirrored(transform.value);
  await applyTransform(() => {
    const { frameWidth } = getFrameDimensions();
    customPanX.value = frameWidth - (customPanX.value + sourceCanvas.width * customZoom.value);
  });
}

async function applyTransform(relayoutCustom) {
  if (!decodedCanvas) return;
  sourceCanvas = orientCanvas(decodedCanvas, transform.value);
  if (scaleMode.value === "custom") relayoutCustom();
  if (isReady.value) await updatePreview();
}

async function loadAndProcessImage(file) {
  if (!originalCanvasRef.value || !processedCanvasRef.value) return;

  processing.value = true;

  try {
    const img = await loadImage(file);
    if (file !== props.imageFile || !originalCanvasRef.value) return;

    decodedCanvas = document.createElement("canvas");
    decodedCanvas.width = img.width;
    decodedCanvas.height = img.height;
    decodedCanvas.getContext("2d").drawImage(img, 0, 0);
    const recipe = readRecipe(props.editRecipe);
    transform.value = recipe?.transform ?? { ...IDENTITY };

    // The layout watchers run synchronously. Suspend them during initialization
    // so entering Manual cannot overwrite a restored zoom and position.
    sourceCanvas = null;
    scaleMode.value = recipe?.scaleMode ?? props.params?.scaleMode ?? "cover";
    bgColorMode.value = recipe?.backgroundColor ?? props.params?.backgroundColor ?? "white";
    sourceCanvas = orientCanvas(decodedCanvas, transform.value);
    if (recipe?.manual) {
      const layout = restoreManual(recipe.manual, sourceCanvas, getFrameDimensions());
      customZoom.value = layout.zoom;
      customPanX.value = layout.panX;
      customPanY.value = layout.panY;
    } else if (scaleMode.value === "custom") {
      initCustomMode();
    }

    await updatePreview();
  } catch (error) {
    if (file !== props.imageFile || !originalCanvasRef.value) return;
    console.error("No se ha podido abrir la foto.", error);
    emit("error", error);
  } finally {
    processing.value = false;
  }
}

async function updatePreview() {
  if (!sourceCanvas || !originalCanvasRef.value || !processedCanvasRef.value || !imageProcessor)
    return;

  const processingParams = {
    exposure: props.params.exposure,
    saturation: props.params.saturation,
    toneMode: props.params.toneMode,
    contrast: props.params.contrast,
    strength: props.params.strength,
    shadowBoost: props.params.shadowBoost,
    highlightCompress: props.params.highlightCompress,
    midpoint: props.params.midpoint,
    colorMethod: props.params.colorMethod,
    ditherAlgorithm: props.params.ditherAlgorithm,
    compressDynamicRange: props.params.compressDynamicRange,
  };

  const palette = currentPalette();

  const { frameWidth, frameHeight } = getFrameDimensions();

  // For preview, pass oriented frame dimensions directly (no orientation
  // flag — we don't want the native-layout rotation that the upload needs).
  const commonOpts = {
    displayWidth: frameWidth,
    displayHeight: frameHeight,
    palette,
    params: processingParams,
    scaleMode: scaleMode.value,
    backgroundColor: bgColorMode.value,
    zoom: customZoom.value,
    panX: customPanX.value,
    panY: customPanY.value,
  };

  // Match the upload quantizer. Apply ink appearance only when drawing the proof.
  const result = imageProcessor.processImage(sourceCanvas, {
    ...commonOpts,
    usePerceivedOutput: appStore.isGrayscale,
  });

  // Process without dithering for histogram
  const preDitherResult = imageProcessor.processImage(sourceCanvas, {
    ...commonOpts,
    skipDithering: true,
  });
  histogram.value = calculateHistogram(preDitherResult.canvas);

  // Update canvas dimensions
  const actualWidth = result.canvas.width;
  const actualHeight = result.canvas.height;
  originalCanvasRef.value.width = actualWidth;
  originalCanvasRef.value.height = actualHeight;
  processedCanvasRef.value.width = actualWidth;
  processedCanvasRef.value.height = actualHeight;

  // Scale down the visual size if larger than 800px while maintaining aspect ratio
  const MAX_PREVIEW_SIZE = 800;
  let styleWidth = actualWidth;
  let styleHeight = actualHeight;

  if (styleWidth > MAX_PREVIEW_SIZE || styleHeight > MAX_PREVIEW_SIZE) {
    const ratio = Math.min(MAX_PREVIEW_SIZE / styleWidth, MAX_PREVIEW_SIZE / styleHeight);
    styleWidth = Math.round(styleWidth * ratio);
    styleHeight = Math.round(styleHeight * ratio);
  }

  if (originalCanvasRef.value) {
    originalCanvasRef.value.style.width = `${styleWidth}px`;
    originalCanvasRef.value.style.height = "";
  }
  if (processedCanvasRef.value) {
    processedCanvasRef.value.style.width = `${styleWidth}px`;
    processedCanvasRef.value.style.height = "";
  }

  const clean = cleanOriginal(imageProcessor, sourceCanvas, commonOpts);
  originalCanvasRef.value.getContext("2d").drawImage(clean, 0, 0);
  result.originalCanvas = clean;

  // Draw processed result (with dithering)
  const processedCtx = processedCanvasRef.value.getContext("2d");
  if (appStore.isGrayscale) processedCtx.drawImage(result.canvas, 0, 0);
  else processedCtx.putImageData(proofImage(result.canvas), 0, 0);

  emit("processed", result);
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("No se ha podido abrir la foto."));
    };
    img.src = url;
  });
}

// Pointer events keep a drag active even if a finger slips outside the frame.
function onPointerDown(event) {
  if (!event.isPrimary || event.button !== 0) return;
  event.currentTarget.setPointerCapture(event.pointerId);
  if (scaleMode.value === "custom") {
    isPanning.value = true;
    panStartX = event.clientX;
    panStartY = event.clientY;
    panStartImgX = customPanX.value;
    panStartImgY = customPanY.value;
    event.preventDefault();
  } else {
    isDragging.value = true;
    updateSlider(event);
  }
}

function onPointerMove(event) {
  if (!event.isPrimary) return;
  if (isPanning.value && scaleMode.value === "custom") {
    const scale = getPreviewScale();
    const dx = (event.clientX - panStartX) / scale;
    const dy = (event.clientY - panStartY) / scale;
    customPanX.value = panStartImgX + dx;
    customPanY.value = panStartImgY + dy;
    quickFrameUpdate();
    debouncedUpdatePreview();
  } else if (isDragging.value) {
    updateSlider(event);
  }
}

function onPointerUp(event) {
  if (!event.isPrimary) return;
  if (isPanning.value) {
    isPanning.value = false;
    if (processDebounceTimer) {
      clearTimeout(processDebounceTimer);
      processDebounceTimer = null;
    }
    updatePreview();
  }
  isDragging.value = false;
}

function onWheel(event) {
  if (scaleMode.value !== "custom" || !sourceCanvas) return;
  event.preventDefault();
  zoomAt(event.deltaY > 0 ? 0.95 : 1.05, event);
}
function zoomAt(zoomFactor, event) {
  if (!sourceCanvas || !originalCanvasRef.value) return;
  const { frameWidth, frameHeight } = getFrameDimensions();
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const fitScale = Math.min(frameWidth / srcW, frameHeight / srcH);
  const maxZoomVal = Math.max(frameWidth / srcW, frameHeight / srcH) * 5;

  let newZoom = customZoom.value * zoomFactor;
  newZoom = Math.max(fitScale * 0.25, Math.min(maxZoomVal, newZoom));

  // Zoom around mouse position
  const scale = getPreviewScale();
  const rect = originalCanvasRef.value.getBoundingClientRect();
  const mouseFrameX = event ? (event.clientX - rect.left) / scale : frameWidth / 2;
  const mouseFrameY = event ? (event.clientY - rect.top) / scale : frameHeight / 2;

  const zoomRatio = newZoom / customZoom.value;
  customPanX.value = mouseFrameX - (mouseFrameX - customPanX.value) * zoomRatio;
  customPanY.value = mouseFrameY - (mouseFrameY - customPanY.value) * zoomRatio;
  customZoom.value = newZoom;

  quickFrameUpdate();
  debouncedUpdatePreview();
}

function updateSlider(event) {
  const container = event.currentTarget;
  const rect = container.getBoundingClientRect();
  const x = event.clientX - rect.left;
  sliderPosition.value = Math.max(0, Math.min(100, (x / rect.width) * 100));
}

// Expose method for upload component to get framed canvas and background mask
defineExpose({
  scaleMode,
  getPalette: currentPalette,
  getUploadParams() {
    return {
      ...getFrameDimensions(),
      backgroundColorName: bgColorMode.value,
      transform: { ...transform.value },
      zoom: customZoom.value,
      panX: customPanX.value,
      panY: customPanY.value,
    };
  },
});

onUnmounted(() => {
  if (processDebounceTimer) clearTimeout(processDebounceTimer);
});
</script>

<template>
  <v-card>
    <v-card-text>
      <div class="d-flex flex-column align-center">
        <div class="photo-tools d-flex flex-wrap justify-center ga-2 mb-3 w-100">
          <!-- Scale Mode Selector -->
          <v-btn-toggle
            v-model="scaleMode"
            aria-label="Encuadre"
            class="framing-buttons"
            mandatory
            color="primary"
            variant="outlined"
            density="compact"
          >
            <v-btn value="cover" size="small">
              <v-icon start size="small">mdi-crop-free</v-icon>
              Rellenar
            </v-btn>
            <v-btn value="fit" size="small">
              <v-icon start size="small">mdi-fit-to-screen</v-icon>
              Entera
            </v-btn>
            <v-btn value="custom" size="small">
              <v-icon start size="small">mdi-cursor-move</v-icon>
              Manual
            </v-btn>
          </v-btn-toggle>

          <!-- Rotate / mirror the picture before it is laid out. Plain small
               buttons rather than icon buttons, so they get the same height
               and padding as the Cover / Fit / Custom ones beside them. -->
          <v-btn-group variant="outlined" density="compact" divided>
            <v-btn
              size="small"
              title="Girar a la izquierda"
              aria-label="Girar a la izquierda"
              @click="rotate(-1)"
            >
              <v-icon size="small">mdi-rotate-left</v-icon>
            </v-btn>
            <v-btn
              size="small"
              title="Girar a la derecha"
              aria-label="Girar a la derecha"
              @click="rotate(1)"
            >
              <v-icon size="small">mdi-rotate-right</v-icon>
            </v-btn>
            <v-btn
              size="small"
              title="Voltear en horizontal"
              aria-label="Voltear en horizontal"
              :aria-pressed="transform.flipH"
              :active="transform.flipH"
              :color="transform.flipH ? 'primary' : undefined"
              @click="mirror"
            >
              <v-icon size="small">mdi-flip-horizontal</v-icon>
            </v-btn>
          </v-btn-group>
        </div>

        <!-- Background color selector (only for fit/custom modes) -->
        <div v-if="scaleMode !== 'cover'" class="d-flex align-center mb-3">
          <span class="text-caption text-medium-emphasis mr-2">Fondo</span>
          <v-btn-toggle
            v-model="bgColorMode"
            mandatory
            color="primary"
            variant="outlined"
            density="compact"
          >
            <v-btn value="black" size="small">Negro</v-btn>
            <v-btn value="white" size="small">Blanco</v-btn>
          </v-btn-toggle>
        </div>

        <div class="d-flex flex-wrap ga-2 justify-center align-end w-100">
          <!-- Comparison / Custom Container -->
          <div
            class="comparison-container"
            :class="{ 'custom-mode': scaleMode === 'custom' }"
            :tabindex="scaleMode === 'custom' ? undefined : 0"
            :role="scaleMode === 'custom' ? 'img' : 'slider'"
            :aria-label="
              scaleMode === 'custom'
                ? 'Encuadre manual de la foto'
                : 'Comparar el original con la vista previa'
            "
            :aria-valuenow="scaleMode === 'custom' ? undefined : Math.round(sliderPosition)"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
            @keydown.left.prevent="sliderPosition = Math.max(0, sliderPosition - 5)"
            @keydown.right.prevent="sliderPosition = Math.min(100, sliderPosition + 5)"
            @wheel="onWheel"
          >
            <div class="canvas-wrapper">
              <canvas ref="originalCanvasRef" class="preview-canvas" />
              <canvas
                ref="processedCanvasRef"
                class="preview-canvas processed"
                :style="{
                  clipPath: scaleMode !== 'custom' ? `inset(0 0 0 ${sliderPosition}%)` : 'none',
                }"
              />
              <!-- Comparison slider (hidden in custom mode) -->
              <div
                v-if="scaleMode !== 'custom'"
                class="slider-line"
                :style="{ left: `${sliderPosition}%` }"
              >
                <div class="slider-handle">
                  <v-icon size="small"> mdi-arrow-left-right </v-icon>
                </div>
              </div>
            </div>
            <div class="comparison-labels d-flex justify-space-between mt-2">
              <template v-if="scaleMode !== 'custom'">
                <span class="text-caption">← Original</span>
                <span class="text-caption">Tinta electrónica →</span>
              </template>
              <span v-else class="text-caption text-medium-emphasis">
                Arrastra para mover la foto.
              </span>
            </div>
          </div>

          <div v-if="scaleMode === 'custom'" class="d-flex align-center justify-center ga-3 w-100">
            <v-btn icon aria-label="Alejar" variant="tonal" @click="zoomAt(1 / 1.2)"
              ><span class="text-h5">−</span></v-btn
            >
            <span>Zoom</span>
            <v-btn icon aria-label="Acercar" variant="tonal" @click="zoomAt(1.2)"
              ><span class="text-h5">+</span></v-btn
            >
          </div>
          <!-- Tone Curve. In wide-edit mode it teleports to the top of the
               controls column; otherwise it stays inline below the preview.
               `defer` lets the target (rendered later in the tree) resolve. -->
          <Teleport defer :to="toneCurveTeleport" :disabled="!toneCurveTeleport">
            <v-card variant="outlined" class="tone-curve-card">
              <v-card-subtitle class="pt-2"> Curva de tonos </v-card-subtitle>
              <div class="d-flex justify-center pa-4">
                <ToneCurve
                  :params="params"
                  :palette="effectivePalette"
                  :histogram="histogram"
                  class="curve-canvas"
                />
              </div>
            </v-card>
          </Teleport>
        </div>

        <v-progress-linear v-if="processing" indeterminate color="primary" class="mt-2" />
      </div>
    </v-card-text>
  </v-card>
</template>

<style scoped>
.comparison-container {
  position: relative;
  cursor: ew-resize;
  user-select: none;
  touch-action: pan-y;
  max-width: 100%;
  min-width: 0;
}

.comparison-container.custom-mode {
  cursor: grab;
  touch-action: none;
}

.comparison-container.custom-mode:active {
  cursor: grabbing;
}

.canvas-wrapper {
  position: relative;
  display: inline-block;
  max-width: 100%;
  background: #f5f5f5;
  border-radius: 8px;
  overflow: hidden;
}

.preview-canvas {
  display: block;
  max-width: 100%;
  height: auto;
}

.preview-canvas.processed {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 1;
}

.slider-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 3px;
  background: white;
  z-index: 2;
  transform: translateX(-50%);
  box-shadow: 0 0 4px rgba(0, 0, 0, 0.3);
}

.slider-handle {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 32px;
  height: 32px;
  background: white;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
}

.curve-canvas {
  border: 1px solid #e0e0e0;
  border-radius: 4px;
}

.tone-curve-card {
  flex-shrink: 0;
  align-self: flex-end;
  max-width: 100%;
}
.v-btn-group {
  min-height: 44px;
  max-width: 100%;
}
.v-btn {
  text-transform: none;
  letter-spacing: normal;
  font-size: 0.875rem;
}
.photo-tools {
  container-type: inline-size;
}
@container (max-width: 360px) {
  .framing-buttons {
    width: 100%;
  }
  .framing-buttons .v-btn {
    flex: 1 1 0;
    min-width: 0;
    padding-inline: 3px;
  }
  .framing-buttons .v-icon {
    display: none;
  }
}
</style>
