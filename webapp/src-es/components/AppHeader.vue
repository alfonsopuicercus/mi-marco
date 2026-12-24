<script setup>
import { ref } from "vue";
import { useAppStore } from "../stores";
const appStore = useAppStore();
const sleepDialog = ref(false),
  rotating = ref(false);
const emit = defineEmits(["back"]);
async function sleep() {
  await appStore.enterSleep();
  sleepDialog.value = false;
}
async function rotate() {
  rotating.value = true;
  try {
    await appStore.rotateNow();
  } finally {
    rotating.value = false;
  }
}
</script>
<template>
  <header class="marco-header">
    <button class="marco-back" type="button" aria-label="Volver a Mi marco" @click="emit('back')">
      <svg
        viewBox="0 0 24 24"
        width="23"
        height="23"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
      >
        <path d="M15 4 7 12l8 8" />
      </svg>
      Mi marco
    </button>
    <div class="d-flex align-center">
      <span v-if="appStore.battery.connected" class="text-caption"
        >{{ appStore.battery.charging ? "Cargando · " : "" }}{{ appStore.battery.level }} %</span
      >
      <v-btn
        icon="mdi-rotate-right"
        variant="text"
        title="Foto siguiente"
        aria-label="Foto siguiente"
        :loading="rotating"
        @click="rotate"
      />
      <v-btn
        icon="mdi-sleep"
        variant="text"
        title="Suspender el marco"
        aria-label="Suspender el marco"
        @click="sleepDialog = true"
      />
    </div>
  </header>
  <v-dialog v-model="sleepDialog" max-width="380">
    <v-card
      ><v-card-title>¿Suspender el marco?</v-card-title>
      <v-card-text
        >El marco se desconectará del wifi. Para volver a usarlo, pulsa el botón 3 de la
        placa.</v-card-text
      >
      <v-card-actions
        ><v-spacer /><v-btn variant="text" @click="sleepDialog = false">Cancelar</v-btn
        ><v-btn color="primary" @click="sleep">Suspender</v-btn></v-card-actions
      >
    </v-card>
  </v-dialog>
</template>
