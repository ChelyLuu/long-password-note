<script setup lang="ts">
import { computed } from 'vue';
import { initials } from '../utils/format';
const props = defineProps<{ name: string; color?: string; size?: 'sm' | 'normal' | 'lg'; src?: string }>();
const label = computed(() => initials(props.name));
</script>
<template>
  <span class="avatar" :class="size || 'normal'" :style="{ background: color || 'var(--accent)' }"><img v-if="src" :src="src" :alt="name" /><template v-else>{{ label }}</template></span>
</template>
