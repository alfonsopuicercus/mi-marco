<script setup>
import SpanishApp from "../src-es/views/MainApp.vue";
import { spanishPanel } from "../src-es/language.js";
</script>
<template>
  <SpanishApp v-if="spanishPanel" />
  <router-view v-else />
</template>
