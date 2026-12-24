<script setup>
import { computed, onBeforeUnmount, ref, shallowReactive } from "vue";
import { useAppStore } from "../stores";
import { panelCanvas } from "../utils/panelPreview.js";

const appStore = useAppStore();
const emit = defineEmits(["edit"]);
function editPhoto() {
  displayDialog.value = false;
  emit("edit", imageToDisplay.value);
}

const newAlbumDialog = ref(false);
const newAlbumName = ref("");
const deleteAlbumDialog = ref(false);
const albumToDelete = ref(null);
const displayLoading = ref(false);
const displayDialog = ref(false);
const imageToDisplay = ref(null);
const deleteImageDialog = ref(false);
const imageToDelete = ref(null);
const moveImageDialog = ref(false);
const imageToMove = ref(null);
const moveTarget = ref(null);
const moveLoading = ref(false);
const moveTargets = computed(() =>
  appStore.sortedAlbums.filter((album) => album.name !== imageToMove.value?.album)
);

// The store says whether an action worked; the dialogs used to close as if it had, whatever the frame
// answered (a name with a slash, an album that exists, a card that is busy).
const galleryMessage = ref("");
const galleryMessageOpen = ref(false);
function tellFailure(text) {
  galleryMessage.value = text;
  galleryMessageOpen.value = true;
}

async function createAlbum() {
  if (newAlbumName.value.trim()) {
    if (!(await appStore.createAlbum(newAlbumName.value))) {
      // the dialog stays open: the name can be corrected
      tellFailure(
        "No se ha podido crear el álbum. Elige un nombre que no esté en uso y que no contenga barras (/)."
      );
      return;
    }
    newAlbumName.value = "";
    newAlbumDialog.value = false;
  }
}

function confirmDeleteAlbum(album) {
  albumToDelete.value = album;
  deleteAlbumDialog.value = true;
}

async function deleteAlbum() {
  if (albumToDelete.value) {
    if (!(await appStore.deleteAlbum(albumToDelete.value.name))) {
      tellFailure("No se ha podido eliminar el álbum.");
    }
    albumToDelete.value = null;
    deleteAlbumDialog.value = false;
  }
}

function confirmDisplayImage(image) {
  imageToDisplay.value = image;
  displayDialog.value = true;
}

async function displayImage() {
  if (imageToDisplay.value) {
    displayDialog.value = false;
    displayLoading.value = true;
    if (!(await appStore.displayImage(imageToDisplay.value.album, imageToDisplay.value.filename))) {
      tellFailure("No se ha podido mostrar la foto en el marco.");
    }
    displayLoading.value = false;
    imageToDisplay.value = null;
  }
}

function confirmDeleteImage(image) {
  imageToDelete.value = image;
  deleteImageDialog.value = true;
}

async function deleteImage() {
  if (imageToDelete.value) {
    if (!(await appStore.deleteImage(imageToDelete.value.album, imageToDelete.value.filename))) {
      tellFailure("No se ha podido eliminar la foto.");
    }
    imageToDelete.value = null;
    deleteImageDialog.value = false;
  }
}

function confirmMoveImage(image) {
  imageToMove.value = image;
  moveTarget.value = null;
  moveImageDialog.value = true;
}

async function moveImage() {
  if (!imageToMove.value || !moveTarget.value) return;
  moveLoading.value = true;
  const image = imageToMove.value;
  const result = await appStore.moveImage(image.album, image.filename, moveTarget.value);
  moveLoading.value = false;
  if (!result.success) {
    // the dialog stays open: another album can be picked
    tellFailure(result.message);
    return;
  }
  imageToMove.value = null;
  moveImageDialog.value = false;
}

function getThumbnailUrl(image) {
  return `/api/image?filepath=${encodeURIComponent(image.album + "/" + image.thumbnail)}`;
}

// Each visible panel file has one request and one preview shared by its tile
// and dialogs. The frame serves files serially, so avoid flooding its sockets.
const previews = shallowReactive(new Map());
const jobs = new Map();
const observed = new WeakMap();
let active = 0;
const observer =
  typeof IntersectionObserver === "undefined"
    ? null
    : new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries) {
          const image = observed.get(target);
          if (image) setVisible(target, image, isIntersecting);
        }
      });

function isPanelFile(image) {
  return /\.epdgz$/i.test(image.filename);
}

function previewUrl(image) {
  return isPanelFile(image) ? previews.get(image) : image.thumbnail && getThumbnailUrl(image);
}

function setVisible(el, image, visible) {
  let job = jobs.get(image);
  if (visible) {
    if (!job) {
      job = { viewers: new Set(), controller: null };
      jobs.set(image, job);
    }
    job.viewers.add(el);
    pump();
  } else if (job?.viewers.delete(el) && !job.viewers.size) {
    job.controller?.abort();
    const url = previews.get(image);
    if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    previews.delete(image);
    jobs.delete(image);
  }
}

function pump() {
  for (const [image, job] of jobs) {
    if (active >= 2) break;
    if (job.controller) continue;
    const controller = new AbortController();
    job.controller = controller;
    active++;
    loadPreview(image, controller.signal).finally(() => {
      active--;
      pump();
    });
  }
}

async function loadPreview(image, signal) {
  try {
    const path = encodeURIComponent(image.album + "/" + image.filename);
    const response = await fetch(`/api/image?filepath=${path}`, { cache: "no-store", signal });
    if (!response.ok) throw new Error();
    // Older firmware labels EPD files as JPEG. Use the actual bytes.
    const canvas = await panelCanvas(await response.blob());
    if (signal.aborted) return;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    if (!blob) throw new Error();
    if (!signal.aborted) previews.set(image, URL.createObjectURL(blob));
  } catch {
    if (!signal.aborted) previews.set(image, image.thumbnail ? getThumbnailUrl(image) : null);
  }
}

const vPreview = {
  mounted(el, { value: image, modifiers }) {
    if (!isPanelFile(image)) return;
    observed.set(el, image);
    if (observer && !modifiers.dialog) observer.observe(el);
    else setVisible(el, image, true);
  },
  beforeUnmount(el) {
    observer?.unobserve(el);
    setVisible(el, observed.get(el), false);
    observed.delete(el);
  },
};
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <v-card>
    <v-card-title class="d-flex align-center">
      <v-icon icon="mdi-image-multiple" class="mr-2" />
      Álbumes y fotos
    </v-card-title>

    <v-card-text>
      <!-- Album List -->
      <div class="d-flex align-center mb-2">
        <span class="text-body-2 text-grey">
          Marca los álbumes que quieras mostrar. Pulsa en el nombre para ver las fotos.
        </span>
        <v-spacer />
        <v-btn color="primary" size="small" @click="newAlbumDialog = true">
          <v-icon icon="mdi-plus" start />
          Nuevo álbum
        </v-btn>
      </div>

      <div class="d-flex align-center flex-wrap gap-2 mb-4">
        <div
          v-for="album in appStore.sortedAlbums"
          :key="album.name"
          class="album-chip d-flex align-center"
          :class="{ 'album-chip--selected': appStore.selectedAlbum === album.name }"
        >
          <v-checkbox-btn
            :model-value="album.enabled"
            :aria-label="`Incluir ${appStore.albumLabel(album.name)} en el cambio automático de fotos`"
            color="primary"
            hide-details
            density="compact"
            @click.stop
            @update:model-value="appStore.toggleAlbumEnabled(album.name, $event)"
          />
          <span class="album-name" @click="appStore.selectAlbum(album.name)">
            {{ appStore.albumLabel(album.name) }}
          </span>
          <v-btn
            v-if="album.name !== 'Default'"
            icon
            size="x-small"
            variant="text"
            :aria-label="`Eliminar el álbum ${appStore.albumLabel(album.name)}`"
            @click.stop="confirmDeleteAlbum(album)"
          >
            <v-icon size="small"> mdi-close </v-icon>
          </v-btn>
        </div>
      </div>

      <v-divider class="my-4" />

      <!-- Image Gallery -->
      <div class="d-flex align-center mb-4">
        <h3 class="text-h6">
          {{ appStore.albumLabel(appStore.selectedAlbum) }}
        </h3>
        <v-spacer />
        <v-progress-circular v-if="displayLoading" indeterminate size="24" class="mr-2" />
        <span v-if="displayLoading" class="text-body-2 text-grey"> Actualizando el marco… </span>
      </div>

      <div v-if="appStore.loading.images" class="d-flex justify-center align-center py-12">
        <v-progress-circular indeterminate color="primary" />
      </div>

      <template v-else>
        <v-row v-if="appStore.currentAlbumImages.length > 0">
          <v-col
            v-for="image in appStore.currentAlbumImages"
            :key="image.album + '/' + image.filename"
            cols="6"
            sm="4"
            md="3"
            lg="2"
          >
            <v-card variant="outlined" class="image-card">
              <button
                v-preview="image"
                type="button"
                class="gallery-preview cursor-pointer bg-grey-lighten-3"
                :aria-label="`Ver ${image.filename}`"
                @click="confirmDisplayImage(image)"
              >
                <img
                  v-if="previewUrl(image)"
                  :src="previewUrl(image)"
                  loading="lazy"
                  :alt="image.filename"
                />
                <v-progress-circular
                  v-else-if="isPanelFile(image) && !previews.has(image)"
                  indeterminate
                  size="24"
                  aria-label="Cargando vista previa"
                />
                <template v-else>
                  <v-icon icon="mdi-image-outline" size="32" color="grey" />
                  <span
                    class="text-caption text-medium-emphasis text-truncate"
                    style="max-width: 100%"
                    >{{ image.filename }}</span
                  >
                </template>
              </button>
              <div class="delete-hotspot">
                <v-btn
                  icon="mdi-delete"
                  size="x-small"
                  color="error"
                  class="delete-overlay"
                  title="Eliminar foto"
                  aria-label="Eliminar foto"
                  @click.stop="confirmDeleteImage(image)"
                />
              </div>
              <div v-if="appStore.albums.length > 1" class="move-hotspot">
                <v-btn
                  icon="mdi-folder-move-outline"
                  size="x-small"
                  color="primary"
                  class="delete-overlay"
                  title="Mover a otro álbum"
                  aria-label="Mover a otro álbum"
                  @click.stop="confirmMoveImage(image)"
                />
              </div>
            </v-card>
          </v-col>
        </v-row>

        <v-alert v-else type="info" variant="tonal" class="mt-4">
          Este álbum está vacío. Sube tu primera foto.
        </v-alert>
      </template>
    </v-card-text>
  </v-card>

  <!-- New Album Dialog -->
  <v-dialog v-model="newAlbumDialog" max-width="400">
    <v-card>
      <v-card-title>Crear un álbum</v-card-title>
      <v-card-text>
        <v-text-field
          v-model="newAlbumName"
          label="Nombre del álbum"
          autofocus
          @keyup.enter="createAlbum"
        />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="newAlbumDialog = false"> Cancelar </v-btn>
        <v-btn color="primary" :disabled="!newAlbumName.trim()" @click="createAlbum"> Crear </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- Delete Album Dialog -->
  <v-dialog v-model="deleteAlbumDialog" max-width="400">
    <v-card>
      <v-card-title>¿Eliminar el álbum?</v-card-title>
      <v-card-text>
        Se eliminarán el álbum «{{ appStore.albumLabel(albumToDelete?.name) }}» y todas sus fotos.
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="deleteAlbumDialog = false"> Cancelar </v-btn>
        <v-btn color="error" @click="deleteAlbum"> Eliminar </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- Display Image Dialog -->
  <v-dialog v-model="displayDialog" max-width="400">
    <v-card>
      <v-card-title>
        <v-icon icon="mdi-monitor" class="mr-2" />
        ¿Mostrar la foto?
      </v-card-title>
      <v-card-text>
        <div class="mb-3">Esta foto sustituirá a la que se ve ahora en el marco.</div>
        <div
          v-if="imageToDisplay"
          :key="imageToDisplay.album + '/' + imageToDisplay.filename"
          v-preview.dialog="imageToDisplay"
          class="d-flex justify-center"
        >
          <img
            v-if="previewUrl(imageToDisplay)"
            :src="previewUrl(imageToDisplay)"
            :alt="imageToDisplay.filename"
            class="confirm-thumb"
          />
          <v-progress-circular
            v-else-if="isPanelFile(imageToDisplay) && !previews.has(imageToDisplay)"
            indeterminate
            aria-label="Cargando vista previa"
          />
          <span v-else>{{ imageToDisplay.filename }}</span>
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="displayDialog = false"> Cancelar </v-btn>
        <v-btn color="primary" variant="tonal" @click="editPhoto"> Editar foto </v-btn>
        <v-btn color="primary" @click="displayImage"> Mostrar </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- Delete Image Dialog -->
  <v-dialog v-model="deleteImageDialog" max-width="400">
    <v-card>
      <v-card-title>
        <v-icon icon="mdi-delete" color="error" class="mr-2" />
        ¿Eliminar la foto?
      </v-card-title>
      <v-card-text>
        <div class="mb-3">¿Seguro que quieres eliminar esta foto del marco?</div>
        <div
          v-if="imageToDelete"
          :key="imageToDelete.album + '/' + imageToDelete.filename"
          v-preview.dialog="imageToDelete"
          class="d-flex justify-center"
        >
          <img
            v-if="previewUrl(imageToDelete)"
            :src="previewUrl(imageToDelete)"
            :alt="imageToDelete.filename"
            class="confirm-thumb"
          />
          <span v-else>{{ imageToDelete.filename }}</span>
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="deleteImageDialog = false"> Cancelar </v-btn>
        <v-btn color="error" @click="deleteImage"> Eliminar </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <!-- Move Image Dialog -->
  <v-dialog v-model="moveImageDialog" max-width="400">
    <v-card>
      <v-card-title>
        <v-icon icon="mdi-folder-move-outline" class="mr-2" />
        Mover a otro álbum
      </v-card-title>
      <v-card-text>
        <v-radio-group v-model="moveTarget" hide-details>
          <v-radio
            v-for="album in moveTargets"
            :key="album.name"
            :label="appStore.albumLabel(album.name)"
            :value="album.name"
          />
        </v-radio-group>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="moveImageDialog = false"> Cancelar </v-btn>
        <v-btn color="primary" :disabled="!moveTarget" :loading="moveLoading" @click="moveImage">
          Mover
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-snackbar v-model="galleryMessageOpen" color="error" :timeout="6000">
    {{ galleryMessage }}
  </v-snackbar>
</template>

<style scoped>
.album-chip {
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 20px;
  padding: 4px 4px 4px 4px;
  background: white;
  cursor: pointer;
  margin-right: 8px;
  margin-bottom: 8px;
}
.album-chip--selected {
  border-color: rgb(var(--v-theme-primary));
  background: rgb(var(--v-theme-primary) / 0.08);
}
.album-name {
  cursor: pointer;
  user-select: none;
  padding: 0 4px;
}
.image-card {
  transition:
    transform 0.2s,
    box-shadow 0.2s;
}
.image-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
}
.cursor-pointer {
  cursor: pointer;
}
.gallery-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 1;
}
.gallery-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.delete-hotspot {
  position: absolute;
  top: 0;
  right: 0;
  width: 48px;
  height: 48px;
  z-index: 1;
}
.move-hotspot {
  position: absolute;
  top: 0;
  left: 0;
  width: 48px;
  height: 48px;
  z-index: 1;
}
.delete-overlay {
  position: absolute;
  top: 4px;
  right: 4px;
  opacity: 0;
  transition: opacity 0.2s;
}
.move-hotspot .delete-overlay {
  right: auto;
  left: 4px;
}
/* Reveal the button as soon as the thumbnail itself is hovered or focused,
   not only its top-right corner (which nobody found). */
.image-card:hover .delete-overlay,
.image-card:focus-within .delete-overlay,
.delete-overlay:focus-visible {
  opacity: 1;
}
/* Touch screens have no hover: keep the button visible, with a larger target. */
@media (hover: none) {
  .image-card .delete-overlay {
    opacity: 0.92;
    width: 36px;
    height: 36px;
  }
}
.confirm-thumb {
  max-width: 100%;
  max-height: 60vh;
  display: block;
}
</style>
