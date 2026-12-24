<script setup>
import { computed, ref, watch } from "vue";
import { useAppStore, useSettingsStore } from "../stores";
import WifiNetworkPicker from "./WifiNetworkPicker.vue";
import { mdnsHostname } from "../utils/hostname";
import { hotspotSsid, wifiQrDataUrl } from "../utils/wifiQr";

// The frame's WiFi: the owner's network or its standalone hotspot (#90). Shown
// as it is; changing it (and scanning for networks) waits for "Change". A
// network is joined (with the hotspot kept up) before anything changes.
const settingsStore = useSettingsStore();
const appStore = useAppStore();

const isHotspot = computed(() => settingsStore.deviceSettings.wifiMode === "hotspot");
const hotspotName = computed(() => hotspotSsid(appStore.systemInfo.device_id));
const currentNetwork = computed(() =>
  isHotspot.value
    ? hotspotName.value || "Red del marco"
    : settingsStore.deviceSettings.wifiSsid || "Sin red configurada"
);

const editing = ref(false);
// "sta" or "hotspot": the mode being set up
const targetMode = ref("sta");
// Starts at the network the frame was on, whose saved password a blank keeps;
// settings that load later fill it in unless it was changed meanwhile
const ssid = ref(settingsStore.deviceSettings.wifiSsid);
watch(
  () => settingsStore.deviceSettings.wifiSsid,
  (saved, before) => {
    if (ssid.value === "" || ssid.value === before) ssid.value = saved;
  }
);
const password = ref("");
const passwordHint = computed(() =>
  ssid.value && ssid.value === settingsStore.deviceSettings.wifiSsid
    ? "Deja este campo vacío para usar la contraseña guardada."
    : "Déjalo vacío si la red es abierta."
);
const confirming = ref(false);
// A mode switch went through: the frame is restarting into it
const restarting = ref(false);
// "", "saving", "done" or "error"
const state = ref("");
const message = ref("");
// The hotspot the frame switched to, for joining it from this page
const hotspot = ref(null);
const hotspotQr = computed(() =>
  hotspot.value ? wifiQrDataUrl(hotspot.value.ssid, hotspot.value.password) : ""
);

const hostname = computed(() => `${mdnsHostname(settingsStore.deviceSettings.deviceName)}.local`);

function startEditing() {
  targetMode.value = isHotspot.value ? "hotspot" : "sta";
  ssid.value = settingsStore.deviceSettings.wifiSsid;
  password.value = "";
  state.value = "";
  message.value = "";
  editing.value = true;
}

async function switchToHotspot() {
  confirming.value = false;
  state.value = "saving";
  const result = await settingsStore.switchWifiMode("hotspot");
  if (result.success) {
    state.value = "done";
    restarting.value = true;
    message.value =
      "El marco se está reiniciando. Únete a su red wifi con el código QR de abajo " +
      "o el de la pantalla del marco y abre http://192.168.4.1.";
    if (result.ssid && result.password) {
      hotspot.value = { ssid: result.ssid, password: result.password };
    }
  } else {
    state.value = "error";
    message.value = result.message;
  }
}

async function switchToHomeWifi() {
  state.value = "saving";
  message.value = `Conectando a «${ssid.value}»… Puede tardar hasta 15 segundos.`;
  const result = await settingsStore.switchWifiMode("sta", {
    ssid: ssid.value,
    password: password.value,
  });
  if (result.success) {
    state.value = "done";
    restarting.value = true;
    message.value =
      `Conectado a «${ssid.value}». Al reiniciarse, el marco mostrará un código QR con su dirección. ` +
      `Vuelve a conectar este dispositivo a tu wifi y abre http://${hostname.value}`;
  } else {
    state.value = "error";
    message.value = result.message;
  }
}

// A frame on WiFi moving to another network
async function changeNetwork() {
  state.value = "saving";
  message.value = `Conectando a «${ssid.value}»… La página se volverá a conectar cuando el marco esté en la red.`;
  const result = await settingsStore.changeWifiNetwork(ssid.value, password.value);
  if (result.success) {
    state.value = "done";
    message.value = `El marco está conectado a «${ssid.value}».`;
    editing.value = false;
  } else {
    state.value = "error";
    message.value = result.message;
  }
}

const sameNetwork = computed(
  () => !isHotspot.value && ssid.value === settingsStore.deviceSettings.wifiSsid && !password.value
);
</script>

<template>
  <v-card variant="outlined" class="wifi-settings">
    <v-card-title class="text-subtitle-1">Wifi</v-card-title>
    <v-card-text>
      <div class="d-flex align-center flex-wrap ga-4">
        <div class="flex-grow-1">
          <div class="text-caption text-medium-emphasis">
            {{ isHotspot ? "Red del marco" : "Wifi de casa" }}
          </div>
          <div class="text-body-1 wifi-current">{{ currentNetwork }}</div>
        </div>
        <v-btn v-if="!editing" variant="outlined" :disabled="restarting" @click="startEditing">
          Cambiar
        </v-btn>
      </div>

      <div v-if="editing" class="mt-4">
        <v-btn-toggle
          v-model="targetMode"
          mandatory
          color="primary"
          variant="outlined"
          density="comfortable"
          class="mb-4"
          :disabled="state === 'saving' || state === 'done'"
        >
          <v-btn value="sta">Wifi de casa</v-btn>
          <v-btn value="hotspot">Red del marco</v-btn>
        </v-btn-toggle>

        <template v-if="targetMode === 'sta'">
          <WifiNetworkPicker v-model="ssid" :disabled="state === 'saving'" class="mb-2" />
          <v-text-field
            v-model="password"
            label="Contraseña de la red wifi"
            type="password"
            variant="outlined"
            :hint="passwordHint"
            persistent-hint
            :disabled="state === 'saving'"
            class="mb-2"
          />
          <v-btn
            v-if="isHotspot"
            color="primary"
            :disabled="!ssid || state === 'saving' || state === 'done'"
            :loading="state === 'saving'"
            @click="switchToHomeWifi"
          >
            Usar el wifi de casa
          </v-btn>
          <v-btn
            v-else
            color="primary"
            :disabled="!ssid || sameNetwork || state === 'saving'"
            :loading="state === 'saving'"
            @click="changeNetwork"
          >
            Conectar
          </v-btn>
        </template>

        <template v-else-if="!isHotspot">
          <p class="mb-4">
            Si no hay wifi en casa, el marco puede crear su propia red. Conecta el móvil a esa red
            para elegir las fotos. El marco seguirá mostrando las que tenga guardadas.
          </p>
          <v-btn
            color="primary"
            :disabled="state === 'saving' || state === 'done'"
            :loading="state === 'saving'"
            @click="confirming = true"
          >
            Usar la red del marco
          </v-btn>
        </template>
        <p v-else class="mb-2">El marco ya tiene su propia red wifi.</p>

        <v-btn
          v-if="state !== 'done'"
          variant="text"
          class="ml-2"
          :disabled="state === 'saving'"
          @click="editing = false"
        >
          Cancelar
        </v-btn>
      </div>

      <v-alert
        v-if="state === 'done' || state === 'error' || (state === 'saving' && message)"
        :type="state === 'error' ? 'error' : state === 'done' ? 'success' : 'info'"
        variant="tonal"
        class="mt-4"
      >
        {{ message }}
      </v-alert>

      <div v-if="hotspot" class="hotspot-join mt-4">
        <img
          :src="hotspotQr"
          alt="Código QR para conectarte a la red wifi del marco"
          class="hotspot-qr"
        />
        <div>
          <div class="text-caption text-medium-emphasis">Red</div>
          <div class="text-body-1 mb-2">{{ hotspot.ssid }}</div>
          <div class="text-caption text-medium-emphasis">Contraseña</div>
          <div class="text-body-1 hotspot-password">{{ hotspot.password }}</div>
        </div>
      </div>
    </v-card-text>

    <v-dialog v-model="confirming" max-width="440">
      <v-card>
        <v-card-title>¿Usar la red del marco?</v-card-title>
        <v-card-text>
          El marco se desconectará de tu wifi y se reiniciará para crear su propia red. Hasta que
          vuelvas a conectarlo al wifi de casa, se pausarán las fotos de internet, Home Assistant y
          las actualizaciones automáticas.
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn @click="confirming = false">Cancelar</v-btn>
          <v-btn color="primary" @click="switchToHotspot">Cambiar</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-card>
</template>

<style scoped>
.wifi-current {
  font-weight: 500;
}

.hotspot-join {
  display: flex;
  gap: 16px;
  align-items: center;
  flex-wrap: wrap;
}

.hotspot-qr {
  width: 160px;
  height: 160px;
  image-rendering: pixelated;
}

.hotspot-password {
  font-family: monospace;
  letter-spacing: 0.05em;
}
</style>
