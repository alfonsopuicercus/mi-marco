<script setup>
import { ref, onMounted, computed, watch } from "vue";
import { useAppStore, useSettingsStore } from "../stores";
import { getPreset } from "@aitjcize/epaper-image-convert";
import { openEdit } from "../utils/openEdit";
import { saveEdit, uploadedPair } from "../utils/saveEdit";
import { makeEditSource, packEditable } from "../utils/editSource";
import { makeRecipe } from "../utils/editRecipe";
import { cleanOriginal } from "../utils/panelPreview";
import ImageProcessing from "./ImageProcessing.vue";
import { IDENTITY, orientCanvas } from "../utils/orientation";
import ProcessingControls from "./ProcessingControls.vue";
import { wideEdit, wideEditFits, wideEditOn } from "../utils/uiPrefs";
import { uploadBaseName } from "../utils/uploadName";

const appStore = useAppStore();
const settingsStore = useSettingsStore();

function toggleWideEdit() {
  wideEdit.value = !wideEdit.value;
}

// A saved photo has its own adjustments. They must never change the defaults
// used by the next upload or the Settings page.
const emit = defineEmits(["close-edit"]);
const editing = ref(null),
  opening = ref(false),
  openError = ref("");
const savedEdit = ref(null),
  editError = ref(""),
  editParams = ref(null),
  editPreset = ref("");
const keepEditable = ref(true),
  confirmReplace = ref(false);
const editingSaved = computed(() => !!editing.value || opening.value || !!openError.value);
const savingEdit = computed(() => editingSaved.value && uploading.value);
const activeParams = computed(() => editParams.value ?? settingsStore.params);
const activePreset = computed(() => (editing.value ? editPreset.value : settingsStore.preset));
function onParamsUpdate(newParams) {
  Object.assign(activeParams.value, newParams);
  if (editing.value) editPreset.value = settingsStore.derivePresetFromParams(editParams.value);
}
function onPresetChange(preset) {
  if (!editing.value) {
    if (preset === "custom") settingsStore.preset = preset;
    else settingsStore.applyPreset(preset);
    return;
  }
  editPreset.value = preset;
  if (preset === "custom") return;
  const values = getPreset(preset);
  if (values) {
    for (const key of Object.keys(editParams.value)) {
      if (Object.hasOwn(values, key)) editParams.value[key] = values[key];
    }
  }
}

async function editSaved(item) {
  if (editingSaved.value || uploading.value) return;
  opening.value = true;
  resetUpload();
  try {
    const entry = await openEdit(item);
    const { params, scaleMode, backgroundColor } = entry.recipe;
    editParams.value = { ...settingsStore.params, ...params, scaleMode, backgroundColor };
    editPreset.value = settingsStore.derivePresetFromParams(editParams.value);
    editing.value = entry;
    keepEditable.value = true;
    opening.value = false;
    await processFile(entry.file);
  } catch (error) {
    openError.value = error.message || "No se pudo abrir la foto del álbum.";
  } finally {
    opening.value = false;
  }
}
function finishEdit() {
  if (uploading.value) return;
  resetUpload();
  editing.value = editParams.value = savedEdit.value = null;
  editError.value = openError.value = "";
  confirmReplace.value = false;
  keepEditable.value = true;
  emit("close-edit");
}
async function displayEdit() {
  if (uploading.value || !savedEdit.value) return;
  uploading.value = true;
  let ok = false;
  try {
    ok = await appStore.displayImage(editing.value.album, savedEdit.value.filename);
  } finally {
    uploading.value = false;
    if (ok) finishEdit();
    else editError.value = "La foto está guardada. No se pudo mostrar en la pantalla.";
  }
}

const fileInput = ref(null);
const uploading = ref(false);
const uploadProgress = ref(0);
const selectedFile = ref(null);

const showPreview = ref(false);
const processedResult = ref(null);
const sourceCanvas = ref(null);
const imageProcessingRef = ref(null);

// Display dimensions
// Display dimensions
// Display dimensions from store
const displayWidth = computed(() => appStore.systemInfo.width);
const displayHeight = computed(() => appStore.systemInfo.height);
const THUMBNAIL_MAX_DIM = 400;

const canSaveToAlbum = computed(() => {
  return appStore.systemInfo.sdcard_inserted || appStore.systemInfo.has_flash_storage;
});

const formatStorageBytes = (bytes) => {
  if (!bytes) return "0 MB";
  return (bytes / 1024 / 1024).toFixed(1).replace(".", ",") + " MB";
};
const storageUsedMBString = computed(() => formatStorageBytes(appStore.systemInfo.storage_used));
const storageTotalMBString = computed(() => formatStorageBytes(appStore.systemInfo.storage_total));
const storageUsedPercent = computed(() => {
  const total = appStore.systemInfo.storage_total || 1;
  const used = appStore.systemInfo.storage_used || 0;
  return Math.round((used / total) * 100);
});
const storageColor = computed(() => {
  const pct = storageUsedPercent.value;
  if (pct > 90) return "error";
  if (pct > 75) return "warning";
  return "success";
});

// Image processor library
let imageProcessor = null;

onMounted(async () => {
  imageProcessor = await import("@aitjcize/epaper-image-convert");
});

function triggerFileSelect() {
  fileInput.value?.click();
}

async function onFileSelected(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  await processFile(file);
}

defineExpose({ processFile, editSaved, editingSaved, savingEdit });

async function processFile(file) {
  processedResult.value = null;
  selectedFile.value = file;

  sourceCanvas.value = null;
  showPreview.value = true;

  // Load image and create source canvas for upload processing
  let img;
  try {
    img = await loadImage(file);
  } catch {
    if (selectedFile.value === file) onImageUnreadable();
    return false;
  }
  if (selectedFile.value !== file) return false;
  sourceCanvas.value = document.createElement("canvas");
  sourceCanvas.value.width = img.width;
  sourceCanvas.value.height = img.height;
  const ctx = sourceCanvas.value.getContext("2d");
  ctx.drawImage(img, 0, 0);

  // Switch to processing tab so user can adjust settings
  settingsStore.activeSettingsTab = "processing";
  return true;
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

async function uploadImage(mode = "upload") {
  if (
    uploading.value ||
    savedEdit.value ||
    !selectedFile.value ||
    !sourceCanvas.value ||
    !imageProcessor
  )
    return;
  confirmReplace.value = false;
  editError.value = "";

  uploading.value = true;
  uploadProgress.value = 0;

  try {
    // Get processing parameters
    const params = {
      exposure: activeParams.value.exposure,
      saturation: activeParams.value.saturation,
      toneMode: activeParams.value.toneMode,
      contrast: activeParams.value.contrast,
      strength: activeParams.value.strength,
      shadowBoost: activeParams.value.shadowBoost,
      highlightCompress: activeParams.value.highlightCompress,
      midpoint: activeParams.value.midpoint,
      colorMethod: activeParams.value.colorMethod,
      ditherAlgorithm: activeParams.value.ditherAlgorithm,
      compressDynamicRange: activeParams.value.compressDynamicRange,
    };

    // Always use native panel dimensions for processing
    const targetWidth = displayWidth.value;
    const targetHeight = displayHeight.value;
    // Saved/applied orientation, matching the preview (updated on save).
    const orientation = settingsStore.appliedOrientation;
    // Dither against exactly the palette the preview shows (for colour
    // panels, SPECTRA6 with the device's calibrated perceived colours). This
    // used to be built separately here from the bare SPECTRA6 constant and
    // only picked up the calibration because the preview overwrote
    // SPECTRA6.perceived in place -- a side effect a preview change could
    // silently drop. The fallback builds the same pair from the store.
    const palette =
      imageProcessingRef.value?.getPalette() ??
      (appStore.isGrayscale
        ? imageProcessor.makeGrayscale({
            levels: appStore.grayLevels,
            blackY: settingsStore.palette?.black_y ?? 0.009,
            whiteY: settingsStore.palette?.white_y ?? 0.65,
            gamma: settingsStore.palette?.gamma ?? 1.42,
          })
        : {
            ...imageProcessor.SPECTRA6,
            perceived:
              settingsStore.palette && Object.keys(settingsStore.palette).length > 0
                ? settingsStore.palette
                : imageProcessor.SPECTRA6.perceived,
          });

    // Get scale mode and params from the preview component
    // Vue auto-unwraps refs from defineExpose, so no .value needed
    const scaleMode = imageProcessingRef.value?.scaleMode || "cover";
    const uploadParams = imageProcessingRef.value?.getUploadParams() || {};

    // Process image with theoretical palette for device at native dimensions,
    // from the picture rotated / mirrored as in the preview. The library
    // handles the panel orientation, scaling (cover/fit/custom), and clean
    // background replacement after dithering.
    const source = orientCanvas(sourceCanvas.value, uploadParams.transform ?? IDENTITY);
    const result = imageProcessor.processImage(source, {
      displayWidth: targetWidth,
      displayHeight: targetHeight,
      palette,
      params,
      orientation,
      scaleMode,
      backgroundColor: uploadParams.backgroundColorName || "white",
      zoom: uploadParams.zoom,
      panX: uploadParams.panX,
      panY: uploadParams.panY,
      usePerceivedOutput: false, // Use theoretical palette
    });

    // Convert dithered canvas to gzip-compressed 4-bit EPD format using the library
    const compressedBuffer = await imageProcessor.createEPDGZ(result.canvas, {
      grayscale: appStore.isGrayscale,
    });
    const rawBlob = new Blob([compressedBuffer], { type: "application/gzip" });

    const baseName = uploadBaseName(selectedFile.value.name, Date.now());
    const rawFilename = `${baseName}.epdgz`;

    const sideways = orientation === "portrait";
    const clean = cleanOriginal(imageProcessor, source, {
      displayWidth: sideways ? targetHeight : targetWidth,
      displayHeight: sideways ? targetWidth : targetHeight,
      scaleMode,
      backgroundColor: uploadParams.backgroundColorName || "white",
      zoom: uploadParams.zoom,
      panX: uploadParams.panX,
      panY: uploadParams.panY,
    });
    const thumbCanvas = imageProcessor.generateThumbnail(clean, THUMBNAIL_MAX_DIM);
    let thumbnailBlob = await new Promise((resolve) => {
      thumbCanvas.toBlob(resolve, "image/jpeg", 0.85);
    });
    if (!thumbnailBlob) throw Error("No se pudo preparar la foto.");
    if (mode !== "display" && canSaveToAlbum.value && keepEditable.value) {
      const master = editing.value?.master || (await makeEditSource(sourceCanvas.value));
      const recipe = makeRecipe({
        params,
        scaleMode,
        uploadParams,
        sourceWidth: sourceCanvas.value.width,
        sourceHeight: sourceCanvas.value.height,
      });
      thumbnailBlob = await packEditable(thumbnailBlob, master, recipe);
    }
    if (editing.value) {
      savedEdit.value = await saveEdit({
        ...editing.value,
        epd: rawBlob,
        thumbnail: thumbnailBlob,
        replace: mode === "replace",
      });
      window.scrollTo(0, 0);
      await appStore.loadSystemInfo();
      await appStore.loadImages(editing.value.album);
      return;
    }
    const thumbFilename = `${baseName}.jpg`;

    // Create form data
    const formData = new FormData();
    formData.append("image", rawBlob, rawFilename);
    formData.append("thumbnail", thumbnailBlob, thumbFilename);

    // Determine upload URL based on mode and capability
    // If mode is 'display' or SD card not available, use display-image endpoint
    const isDirectDisplay = mode === "display" || !canSaveToAlbum.value;

    const album = appStore.selectedAlbum;
    const uploadUrl = isDirectDisplay
      ? "/api/display-image"
      : "/api/upload?album=" + encodeURIComponent(album);
    const response = await fetch(uploadUrl, {
      method: "POST",
      body: formData,
    });
    if (response.ok) {
      await appStore.loadSystemInfo();
      if (!isDirectDisplay) {
        const receipt = await response.json();
        await appStore.loadImages(album);
        if (!uploadedPair(receipt, appStore.images, album, rawFilename, thumbFilename)) {
          showMessage(
            "No se pudo comprobar la foto completa. Revisa el álbum antes de repetir.",
            "error"
          );
          return;
        }
      }
      showMessage(
        isDirectDisplay
          ? "Foto enviada al marco."
          : "Foto guardada en «" + appStore.albumLabel(album) + "».",
        "success"
      );

      // Only reset if we are uploading or if we are in no-sdcard mode
      // If we are in display mode with sdcard, keep the UI open for adjustments
      if (!(canSaveToAlbum.value && mode === "display")) {
        resetUpload();
      }
    } else {
      showMessage(
        "No se ha podido enviar la foto. Comprueba el espacio disponible e inténtalo de nuevo.",
        "error"
      );
    }
  } catch (error) {
    if (editing.value) {
      editError.value = savedEdit.value
        ? "Vuelve a abrir el álbum para ver la foto guardada."
        : error.message || "No se pudo guardar la edición.";
      return;
    }
    console.error("Error al enviar la foto", error);
    showMessage("No se ha podido enviar la foto. Comprueba la conexión al marco.", "error");
  } finally {
    uploading.value = false;
  }
}

function resetUpload() {
  processedResult.value = null;
  selectedFile.value = null;

  showPreview.value = false;
  sourceCanvas.value = null;
  if (fileInput.value) {
    fileInput.value.value = "";
  }
  // Switch back to general tab after upload/cancel
  settingsStore.activeSettingsTab = "general";
}

// AI Generation Logic
const showAiDialog = ref(false);
const aiPrompt = ref("");
// Gemini models that take imageConfig.imageSize (1K/2K/4K)
const GEMINI_IMAGE_SIZE_MODELS = new Set([
  "gemini-nano-banana-2.1",
  "gemini-3.1-flash-image",
  "gemini-3-pro-image",
]);
const aiModel = ref("gpt-image-2.6-flare");
const generatingAi = ref(false);

const aiModelOptions = computed(() => {
  if (aiProvider.value === 0) {
    return [
      { title: "GPT Image 2.6 Flare (rápido)", value: "gpt-image-2.6-flare" },
      { title: "GPT Image 2.6 Sunburst (detallado)", value: "gpt-image-2.6-sunburst" },
      { title: "GPT Image 2.5 Flare", value: "gpt-image-2.5-flare" },
    ];
  } else {
    return [
      { title: "Nano Banana 2.1", value: "gemini-nano-banana-2.1" },
      { title: "Gemini 3.1 Flash Lite Image (económico)", value: "gemini-3.1-flash-lite-image" },
      { title: "Gemini 3 Pro Image", value: "gemini-3-pro-image" },
    ];
  }
});

const aiProvider = ref(0);
const aiProviderOptions = computed(() => {
  const options = [];
  if (settingsStore.deviceSettings.aiCredentials.openaiApiKey) {
    options.push({ title: "OpenAI", value: 0 });
  }
  if (settingsStore.deviceSettings.aiCredentials.googleApiKey) {
    options.push({ title: "Google Gemini", value: 1 });
  }
  return options;
});

// Reset model to first option when provider changes
watch(aiProvider, (newProvider) => {
  aiModel.value = newProvider === 0 ? "gpt-image-2.6-flare" : "gemini-nano-banana-2.1";
});

const showFormatConfirm = ref(false);
const formatting = ref(false);

async function formatStorage() {
  formatting.value = true;
  try {
    const response = await fetch("/api/format-storage", { method: "POST" });
    if (response.ok) {
      showMessage("Almacenamiento formateado.", "success");
      await appStore.loadSystemInfo();
      await appStore.loadImages(appStore.selectedAlbum);
    } else {
      showMessage("No se ha podido formatear el almacenamiento.", "error");
    }
  } catch {
    showMessage("No se ha podido formatear el almacenamiento.", "error");
  } finally {
    formatting.value = false;
    showFormatConfirm.value = false;
  }
}

const snackbar = ref(false);
const snackbarText = ref("");
const snackbarColor = ref("info");

// The chosen file could not be read as an image: say so and drop it, instead
// of a blank preview with buttons that do nothing. A HEIC photo is the usual
// case: only Safari decodes them, and nothing here converts.
function onImageUnreadable() {
  if (editing.value) {
    openError.value = "No se pudo leer la foto guardada. El álbum sigue igual.";
    resetUpload();
    return;
  }
  if (!selectedFile.value) return;
  const name = selectedFile.value?.name ?? "";
  showMessage(
    /\.hei[cf]$/i.test(name)
      ? "Este navegador no puede abrir fotos HEIC. Exporta la foto en JPEG o usa Safari."
      : "No se ha podido abrir la foto. Prueba con un archivo JPG o PNG.",
    "error"
  );
  resetUpload();
}

function showMessage(text, color = "info") {
  snackbarText.value = text;
  snackbarColor.value = color;
  snackbar.value = true;
}

function openAiDialog() {
  const openaiKey = settingsStore.deviceSettings.aiCredentials.openaiApiKey;
  const googleKey = settingsStore.deviceSettings.aiCredentials.googleApiKey;

  if (!openaiKey && !googleKey) {
    showMessage("Primero añade una clave de API en el apartado de IA de Ajustes.", "error");
    settingsStore.activeSettingsTab = "ai";
    return;
  }

  aiPrompt.value = "";
  // Default to OpenAI if key exists, otherwise Google
  aiProvider.value = openaiKey ? 0 : 1;
  aiModel.value = aiProvider.value === 0 ? "gpt-image-2.6-flare" : "gemini-nano-banana-2.1";
  showAiDialog.value = true;
}

async function generateAiImage() {
  generatingAi.value = true;
  try {
    const provider = aiProvider.value;
    const apiKey =
      provider === 0
        ? settingsStore.deviceSettings.aiCredentials.openaiApiKey
        : settingsStore.deviceSettings.aiCredentials.googleApiKey;

    const isPortrait = settingsStore.deviceSettings.displayOrientation === "portrait";
    let src = null;

    if (provider === 0) {
      // OpenAI
      const body = {
        model: aiModel.value,
        prompt: aiPrompt.value,
        n: 1,
        size: isPortrait ? "1024x1536" : "1536x1024",
        // Medium: the picture is dithered down to the panel's few colours,
        // where high mostly adds cost
        quality: "medium",
      };

      const response = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        throw new Error(`El servicio de IA ha devuelto el error ${response.status}.`);
      }

      const data = await response.json();

      if (data.data?.[0]?.b64_json) {
        // All models return b64_json when requested (DALL-E) or by default (GPT Image)
        src = `data:image/png;base64,${data.data[0].b64_json}`;
      } else if (data.data?.[0]?.url) {
        // Fallback: handle URL response if returned
        const urlRes = await fetch(data.data[0].url);
        if (!urlRes.ok) throw new Error("No se ha podido descargar la imagen de OpenAI.");
        const blob = await urlRes.blob();
        src = URL.createObjectURL(blob);
      } else {
        throw new Error("OpenAI no ha devuelto ninguna imagen.");
      }
    } else {
      // Google Gemini
      // Build imageConfig - imageSize only supported by Gemini 3 Pro
      const imageConfig = {
        aspectRatio: isPortrait ? "3:4" : "4:3",
      };

      if (GEMINI_IMAGE_SIZE_MODELS.has(aiModel.value)) {
        // Select imageSize based on display resolution
        // 1K (~1024px), 2K (~2048px), 4K (~4096px)
        const maxDim = Math.max(displayWidth.value, displayHeight.value);
        if (maxDim > 2048) {
          imageConfig.imageSize = "4K";
        } else if (maxDim > 1024) {
          imageConfig.imageSize = "2K";
        } else {
          imageConfig.imageSize = "1K";
        }
      }

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${aiModel.value}:generateContent`,
        {
          method: "POST",
          // In a header, not the URL, where it would end up in logs and errors
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: aiPrompt.value }] }],
            generationConfig: {
              responseModalities: ["Image"],
              imageConfig: imageConfig,
            },
          }),
        }
      );

      if (!response.ok) {
        throw new Error(`El servicio de IA ha devuelto el error ${response.status}.`);
      }

      const data = await response.json();
      // The image is not necessarily the first part: text or thought parts
      // can come before it
      const parts = data.candidates?.[0]?.content?.parts || [];
      const b64 = parts.find((p) => p?.inlineData?.data)?.inlineData?.data;
      if (!b64) {
        throw new Error("Google no ha devuelto ninguna imagen.");
      }
      src = `data:image/jpeg;base64,${b64}`;
    }

    const res = await fetch(src);
    const blob = await res.blob();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = new File([blob], `ai-generated-${timestamp}.jpg`, { type: "image/jpeg" });

    showAiDialog.value = false;
    if (await processFile(file)) showMessage("Imagen generada.", "success");
  } catch (error) {
    showMessage(
      error instanceof TypeError
        ? "No se ha podido conectar con el servicio de IA."
        : `No se ha podido generar la imagen. ${error.message}`,
      "error"
    );
  } finally {
    generatingAi.value = false;
  }
}
</script>

<template>
  <v-card class="mt-4" :class="{ 'wide-edit-card': wideEditOn && showPreview }">
    <v-card-title class="d-flex flex-wrap align-center ga-1 editor-title">
      <v-icon icon="mdi-upload" class="mr-2" />
      Editar foto
      <v-spacer />
      <v-btn
        v-if="showPreview && wideEditFits"
        :icon="wideEditOn ? 'mdi-arrow-collapse-horizontal' : 'mdi-arrow-split-vertical'"
        size="small"
        variant="text"
        :color="wideEditOn ? 'primary' : undefined"
        :title="wideEditOn ? 'Salir de la vista ampliada' : 'Mostrar los controles junto a la foto'"
        class="mr-1"
        @click="toggleWideEdit"
      />
      <template v-if="canSaveToAlbum && appStore.systemInfo.storage_total > 0">
        <div class="d-flex align-center storage-info">
          <v-icon
            :icon="appStore.systemInfo.sdcard_inserted ? 'mdi-sd' : 'mdi-database'"
            size="small"
            class="mr-1"
          />
          <span class="text-body-2 text-medium-emphasis mr-2">
            {{ storageUsedMBString }} / {{ storageTotalMBString }}
          </span>
          <v-chip size="x-small" :color="storageColor" variant="flat" class="text-white">
            {{ storageUsedPercent }}%
          </v-chip>
          <v-btn
            v-if="!editingSaved"
            icon="mdi-delete-sweep"
            size="x-small"
            variant="text"
            class="ml-1"
            title="Formatear almacenamiento"
            aria-label="Formatear almacenamiento"
            @click="showFormatConfirm = true"
          />
        </div>
      </template>
    </v-card-title>

    <v-card-text>
      <!-- Hidden file input -->
      <input
        ref="fileInput"
        type="file"
        accept="image/*"
        style="display: none"
        @change="onFileSelected"
      />

      <p v-if="opening" role="status">Abriendo la foto del álbum…</p>
      <div v-else-if="openError || savedEdit" role="status" class="saved-actions">
        <p v-if="openError">{{ openError }}</p>
        <template v-else>
          <p>
            {{
              savedEdit.warning ||
              (savedEdit.replaced
                ? "Cambios guardados en el álbum."
                : "Copia guardada. La foto anterior sigue en el álbum.")
            }}
          </p>
          <p>La pantalla conserva la imagen anterior hasta el próximo cambio.</p>
          <v-btn block color="primary" size="large" :loading="uploading" @click="displayEdit"
            >Mostrar ahora</v-btn
          >
        </template>
        <v-btn
          id="finishEdit"
          block
          variant="tonal"
          size="large"
          :disabled="uploading"
          @click="finishEdit"
          >Volver al álbum</v-btn
        >
      </div>
      <!-- Upload Area -->
      <v-sheet
        v-else-if="!showPreview"
        class="upload-zone d-flex flex-column align-center justify-center pa-4 text-center"
        rounded
        border
        @click="triggerFileSelect"
        @dragover.prevent
        @drop.prevent="onFileSelected({ target: { files: $event.dataTransfer.files } })"
      >
        <v-btn
          variant="flat"
          color="primary"
          size="large"
          prepend-icon="mdi-image-multiple"
          @click.stop="triggerFileSelect"
          >Elegir foto</v-btn
        >
        <p class="mt-3 mb-1">También puedes arrastrar una foto aquí.</p>
        <p class="text-body-2 text-medium-emphasis">
          JPG, PNG, WebP, GIF y BMP. Para HEIC, usa Safari.
        </p>
        <div class="my-3 d-flex align-center" style="width: 100%">
          <v-divider />
          <span class="mx-2 text-grey text-caption">o</span>
          <v-divider />
        </div>
        <v-btn color="primary" variant="tonal" @click.stop="openAiDialog">
          <v-icon icon="mdi-magic-staff" start />
          Generar con IA
        </v-btn>
      </v-sheet>

      <!-- Preview Area with Processing. In wide-edit mode the processing
           controls render beside the preview instead of in the Settings tab. -->
      <div v-else :inert="uploading" :class="{ 'edit-split': wideEditOn }">
        <div class="edit-preview">
          <p v-if="editing" id="editInfo" class="mb-3 text-body-2">
            <template v-if="editing.kind === 'legacy'"
              >Esta foto solo conserva una versión pequeña con el recorte anterior. Puedes acercarla
              y ajustar los colores, pero no recuperar los bordes que quedaron fuera.</template
            >
            <template v-else-if="editing.kind === 'inks'"
              >Solo quedan los puntos de tinta de la pantalla. Para probar otro recorte o color, te
              recomendamos guardar una copia.</template
            >
            <template v-else
              >Los cambios solo se aplicarán a esta foto de «{{
                appStore.albumLabel(editing.album)
              }}».</template
            >
          </p>
          <ImageProcessing
            :edit-recipe="editing?.recipe"
            ref="imageProcessingRef"
            :image-file="selectedFile"
            :params="activeParams"
            :palette="settingsStore.palette"
            tone-curve-teleport="#tone-curve-slot"
            @processed="processedResult = $event"
            @error="onImageUnreadable"
          />
        </div>
        <div class="edit-controls">
          <details :open="wideEditOn" class="adjustments">
            <summary>Ajustar luz y color</summary>

            <ProcessingControls
              editor
              :params="activeParams"
              :preset="activePreset"
              @update:params="onParamsUpdate"
              @preset-change="onPresetChange"
            />
            <div id="tone-curve-slot" class="mt-4"></div>
          </details>
        </div>
      </div>
    </v-card-text>

    <p v-if="editError" role="alert" class="text-error px-4 pb-4">{{ editError }}</p>
    <div v-if="showPreview && canSaveToAlbum && !savedEdit && !openError" class="px-4 pb-4">
      <label class="d-flex align-center ga-3 font-weight-medium">
        <input
          v-model="keepEditable"
          type="checkbox"
          class="editable-check"
          :disabled="uploading"
        />
        Conservar foto editable
      </label>
      <p class="text-body-2 mt-1">
        Guarda en el marco una copia reducida con los ajustes y las zonas fuera del recorte. Ocupa
        más espacio. Desmarca la casilla para guardar solo la parte visible.
      </p>
    </div>
    <div v-if="showPreview && editing && !savedEdit && !openError" class="saved-actions px-4 pb-4">
      <v-btn
        id="saveEdit"
        color="primary"
        block
        size="large"
        :disabled="!sourceCanvas || !processedResult || uploading"
        @click="confirmReplace = true"
        >Guardar cambios</v-btn
      >
      <v-btn
        id="saveCopy"
        variant="tonal"
        block
        size="large"
        :disabled="!sourceCanvas || !processedResult || uploading"
        @click="uploadImage('copy')"
        >Guardar copia</v-btn
      >
      <p v-if="uploading" role="status">Guardando y comprobando la foto…</p>
      <v-btn id="cancelEdit" variant="text" block :disabled="uploading" @click="finishEdit"
        >Cancelar</v-btn
      >
      <v-dialog v-model="confirmReplace" max-width="400">
        <v-card class="pa-5 saved-actions">
          <h2 class="text-h6">¿Sustituir esta foto?</h2>
          <p>
            La edición reemplazará la foto en «{{ appStore.albumLabel(editing.album) }}». Para
            conservar las dos, cancela y elige «Guardar copia».
          </p>
          <v-btn
            id="confirmEdit"
            block
            color="primary"
            size="large"
            :disabled="uploading"
            @click="uploadImage('replace')"
            >Sustituir foto</v-btn
          >
          <v-btn id="cancelReplace" block variant="text" @click="confirmReplace = false"
            >Cancelar</v-btn
          >
        </v-card>
      </v-dialog>
    </div>
    <v-card-actions v-if="showPreview && !editingSaved" class="editor-actions px-4 pb-4">
      <v-btn variant="text" :disabled="uploading" @click="resetUpload"> Cancelar </v-btn>
      <v-spacer />
      <v-select
        v-if="canSaveToAlbum"
        v-model="appStore.selectedAlbum"
        :items="
          appStore.sortedAlbums.map((a) => ({ title: appStore.albumLabel(a.name), value: a.name }))
        "
        :disabled="uploading"
        label="Álbum"
        variant="outlined"
        density="compact"
        hide-details
        class="editor-album"
      />
      <v-btn
        v-if="canSaveToAlbum"
        color="secondary"
        :disabled="!sourceCanvas || uploading"
        :loading="uploading"
        @click="uploadImage('display')"
      >
        <v-icon icon="mdi-monitor" start />
        Mostrar ahora
      </v-btn>
      <v-btn
        variant="flat"
        color="primary"
        :disabled="!sourceCanvas || uploading"
        :loading="uploading"
        :class="{ 'album-save': canSaveToAlbum }"
        @click="uploadImage('upload')"
      >
        <v-icon :icon="canSaveToAlbum ? 'mdi-upload' : 'mdi-monitor'" start />
        {{ canSaveToAlbum ? "Guardar en álbum" : "Mostrar ahora" }}
      </v-btn>
    </v-card-actions>

    <p v-if="showPreview && !editingSaved && canSaveToAlbum" class="px-4 pb-4 text-body-2">
      «Mostrar ahora» cambia la pantalla sin guardar. «Guardar en álbum» conserva la foto en el
      marco.
    </p>
    <!-- Upload Progress -->
    <v-progress-linear v-if="uploading" :model-value="uploadProgress" color="primary" height="4" />

    <!-- AI Input Dialog -->
    <v-dialog v-model="showAiDialog" max-width="500">
      <v-card>
        <v-card-title>Generar imagen</v-card-title>
        <v-card-text>
          <v-select
            v-model="aiProvider"
            :items="aiProviderOptions"
            item-title="title"
            item-value="value"
            label="Proveedor"
            variant="outlined"
            class="mb-4"
          />
          <v-select
            v-model="aiModel"
            :items="aiModelOptions"
            item-title="title"
            item-value="value"
            label="Modelo"
            variant="outlined"
            class="mb-4"
          />
          <v-textarea
            v-model="aiPrompt"
            label="Descripción"
            variant="outlined"
            rows="3"
            auto-grow
            hint="Describe la imagen que quieres generar."
            persistent-hint
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="showAiDialog = false">Cancelar</v-btn>
          <v-btn color="primary" :loading="generatingAi" @click="generateAiImage"> Generar </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <!-- Format Storage Confirmation Dialog -->
    <v-dialog v-model="showFormatConfirm" max-width="400">
      <v-card>
        <v-card-title>Formatear almacenamiento</v-card-title>
        <v-card-text>
          Se borrarán todas las fotos
          {{ appStore.systemInfo.sdcard_inserted ? "de la tarjeta SD" : "de la memoria interna" }}.
          Esta acción no se puede deshacer.
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="showFormatConfirm = false">Cancelar</v-btn>
          <v-btn color="error" :loading="formatting" @click="formatStorage">Formatear</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <!-- Snackbar for notifications -->
    <v-snackbar v-model="snackbar" :color="snackbarColor" :timeout="4000">
      {{ snackbarText }}
      <template #actions>
        <v-btn variant="text" @click="snackbar = false"> Cerrar </v-btn>
      </template>
    </v-snackbar>
  </v-card>
</template>

<style scoped>
.saved-actions {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.editable-check {
  appearance: auto;
  width: 22px;
  height: 22px;
  accent-color: #00534c;
}
.upload-zone {
  cursor: pointer;
  min-height: 200px;
  transition: background-color 0.2s;
}
.upload-zone:hover {
  background-color: rgba(0, 0, 0, 0.04);
}

/* Wide-edit mode: break the card out of the page column to ~80vw (centered),
   and lay out the preview and processing controls side by side. */
.wide-edit-card {
  width: min(80vw, 1560px);
  position: relative;
  left: 50%;
  transform: translateX(-50%);
}
.edit-split {
  display: flex;
  gap: 24px;
  align-items: flex-start;
  justify-content: center;
}
/* Preview: just enough for the image (the tone curve now lives with the
   controls). Controls: capped so the 3-across rows stay compact instead of
   sprawling across the whole card. */
.edit-preview {
  flex: 0 1 760px;
  min-width: 0;
}
.edit-controls {
  flex: 1 1 0;
  min-width: 0;
  max-width: 900px;
}
.editor-title {
  white-space: normal;
}
.storage-info {
  margin-left: auto;
}
.adjustments {
  margin-top: 12px;
}
.adjustments summary {
  cursor: pointer;
  padding: 14px 0;
  font-size: 1rem;
  font-weight: 600;
}
.editor-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.editor-album {
  min-width: 145px;
  max-width: 240px;
}
.v-btn {
  min-height: 44px;
  text-transform: none;
  letter-spacing: normal;
}
@media (max-width: 700px) {
  .editor-actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .editor-actions .v-spacer {
    display: none;
  }
  .editor-actions .editor-album {
    grid-column: 1 / -1;
    grid-row: 1;
    max-width: none;
  }
  .editor-actions .album-save {
    grid-column: 1 / -1;
  }
  .editor-actions .v-btn {
    margin: 0 !important;
    padding-inline: 4px;
  }
}
</style>
