// The same Vue components as the installed editor, compiled in memory with
// cloud-only controls. Access to hardware endpoints must also be denied by the API.
export function adaptEditor(file, code, patch) {
  switch (file) {
    case "src/main.js":
      return patch(code, [
        ['import router from "./router";', ""],
        [
          'import App from "./App.vue";',
          'import App from "../src-es/views/MainApp.vue";',
        ],
        ["app.use(router);", ""],
      ]);
    case "src-es/language.js":
      return patch(code, [
        [
          /export const spanishPanel =[\s\S]*?;/,
          "export const spanishPanel = true;",
        ],
      ]);
    case "src-es/views/MainApp.vue":
      return patch(code, [
        ['import OtaUpdate from "../components/OtaUpdate.vue";', ""],
        ['query.get("vista") === "actualizar" || ', ""],
        ["    appStore.loadBatteryStatus(),", ""],
        [
          /  if \(section.value === "ajustes"\)[\s\S]*?loaded.value = true;/,
          "  loaded.value = true;",
        ],
        [
          /  \/\/ Refresh battery[\s\S]*?<\/script>/,
          `});
onMounted(() => window.addEventListener("message", receive));
onUnmounted(() => window.removeEventListener("message", receive));
</script>`,
        ],
        [
          /<div v-show="loaded && \(section === 'ajustes'[\s\S]*?<\/div>/,
          "<SettingsPanel v-show=\"loaded && section === 'ajustes'\" />",
        ],
        [/<v-dialog v-model="deviceAsleep"[\s\S]*?<\/v-dialog>/, ""],
      ]);
    case "src-es/components/AppHeader.vue":
      return patch(code, [
        [
          /const sleepDialog =[\s\S]*?async function rotate\(\)/,
          'const rotating = ref(false);\nconst emit = defineEmits(["back"]);\nasync function rotate()',
        ],
        [/<v-btn\s+icon="mdi-sleep"[\s\S]*?\/>/, ""],
        [/<v-dialog v-model="sleepDialog"[\s\S]*?<\/v-dialog>/, ""],
      ]);
    case "src-es/components/ImageUpload.vue":
      return patch(code, [
        [
          /\/\/ AI Generation Logic[\s\S]*?const snackbar =/,
          "const snackbar =",
        ],
        [/function openAiDialog\(\)[\s\S]*?<\/script>/, "</script>"],
        [
          /<v-btn\s+v-if="!editingSaved"\s+icon="mdi-delete-sweep"[\s\S]*?\/>/,
          "",
        ],
        [
          /<div class="my-3 d-flex align-center" style="width: 100%">[\s\S]*?Generar con IA\s*<\/v-btn>/,
          "",
        ],
        [
          /<!-- AI Input Dialog -->[\s\S]*?<!-- Snackbar for notifications -->/,
          "",
        ],
        ["Foto enviada al marco.", "Pendiente de sincronizar."],
        [
          "Guarda en el marco una copia reducida",
          "Guarda en la nube una copia reducida",
        ],
        [
          /«Mostrar ahora» cambia la pantalla[\s\S]*?marco\./,
          "«Enviar al marco» prepara la foto para la próxima conexión. «Guardar en álbum» conserva una copia en la nube.",
        ],
      ]).replaceAll("Mostrar ahora", "Enviar al marco");
    case "src-es/components/AlbumGallery.vue":
      return patch(code, [
        ["Actualizando el marco…", "Enviando la foto…"],
        ["¿Mostrar la foto?", "¿Enviar la foto al marco?"],
        [
          "Esta foto sustituirá a la que se ve ahora en el marco.",
          "El marco podrá descargar esta foto cuando se conecte.",
        ],
        ['@click="displayImage"> Mostrar ', '@click="displayImage"> Enviar '],
      ]);
    case "src-es/components/SettingsPanel.vue":
      return patch(code, [
        [
          /<script setup>[\s\S]*?<\/script>/,
          `<script setup>
import { ref } from "vue";
import { useSettingsStore } from "../stores";
import PaletteCalibration from "./PaletteCalibration.vue";
import ProcessingControls from "./ProcessingControls.vue";
import { wideEditOn } from "../utils/uiPrefs";
const settingsStore = useSettingsStore();
const tab = ref("processing"), saving = ref(false), saveSuccess = ref(false), saveError = ref(false);
const saveBlocker = "", saveMessage = "";
function onParamsUpdate(params) { Object.assign(settingsStore.params, params); }
function onPresetChange(preset) { if (preset !== "custom") settingsStore.applyPreset(preset); }
async function saveSettings() {
  saving.value = true;
  const ok = await settingsStore.saveSettings();
  saving.value = false;
  saveSuccess.value = ok;
  saveError.value = !ok;
  setTimeout(() => { saveSuccess.value = saveError.value = false; }, 3000);
}
</script>`,
        ],
        [
          /<v-tab value="general">[\s\S]*?<\/v-tabs>/,
          `<v-tab value="processing"> Procesamiento </v-tab>
<v-tab value="calibration"> Paleta </v-tab>
</v-tabs>`,
        ],
        [/<!-- General Tab -->[\s\S]*?<!-- Processing Tab -->/, ""],
        [
          /<!-- AI Generation Tab -->[\s\S]*?<\/v-tabs-window>/,
          '<v-tabs-window-item value="calibration"><PaletteCalibration /></v-tabs-window-item></v-tabs-window>',
        ],
        [
          '<v-card-actions class="px-4 pb-4">',
          '<v-card-actions v-if="tab === \'processing\'" class="px-4 pb-4">',
        ],
        [
          /<!-- Restablecer ajustes de fábrica[\s\S]*?<\/template>/,
          "</div></template>",
        ],
      ]);
    case "src-es/components/PaletteCalibration.vue":
      return patch(code, [
        [
          /\/\/ Store original palette[\s\S]*?async function resetPalette\(\)/,
          "async function resetPalette()",
        ],
        [
          /<v-btn color="primary" :loading="loading" @click="startCalibration">[\s\S]*?<\/v-btn>/,
          "",
        ],
        [/<!-- Calibration Flow -->[\s\S]*?<\/template>/, "</div></template>"],
      ]);
  }
}
