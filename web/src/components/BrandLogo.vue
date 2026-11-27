<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { logoSrc, LOGO_EVENT, GRADIENT_EVENT } from '../brand';

const props = withDefaults(defineProps<{ size?: number; round?: number }>(), { size: 36, round: 10 });
const src = ref(logoSrc());
const failed = ref(false);
function sync() { failed.value = false; src.value = logoSrc(); }

onMounted(() => {
  window.addEventListener(LOGO_EVENT, sync);
  window.addEventListener(GRADIENT_EVENT, sync);
  window.addEventListener('storage', sync);
});
onUnmounted(() => {
  window.removeEventListener(LOGO_EVENT, sync);
  window.removeEventListener(GRADIENT_EVENT, sync);
  window.removeEventListener('storage', sync);
});
</script>

<template>
  <img v-if="!failed" class="brand-logo" :src="src" :width="props.size" :height="props.size"
    :style="{ borderRadius: props.round + 'px' }" alt="龙密记" draggable="false" @error="failed = true" />
  <span v-else class="brand-logo brand-fallback" :style="{
    width: props.size + 'px', height: props.size + 'px', borderRadius: props.round + 'px'
  }" aria-label="龙密记">龙</span>
</template>

<style scoped>
.brand-logo { display: block; flex: none; object-fit: contain; }
.brand-fallback {
  display: grid; place-items: center; background: var(--accent); color: var(--on-accent);
  font-size: 15px; font-weight: 700; line-height: 1;
}
</style>
