<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import Icon from './Icon.vue';
const props = defineProps<{ open: boolean; title?: string; subtitle?: string; width?: 'normal' | 'wide' | 'narrow'; hideFooter?: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && props.open) emit('close'); };
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="mask" @mousedown.self="emit('close')">
        <div class="modal" :class="width === 'wide' ? 'wide' : width === 'narrow' ? 'narrow' : ''" role="dialog" aria-modal="true">
          <div class="modal-head">
            <div style="flex:1;min-width:0">
              <h3>{{ title }}</h3>
              <slot name="sub"><p v-if="subtitle">{{ subtitle }}</p></slot>
            </div>
            <button class="icon-btn" :aria-label="'关闭'" @click="emit('close')"><Icon name="x" :size="18" /></button>
          </div>
          <div class="modal-body"><slot /></div>
          <div v-if="$slots.footer && !hideFooter" class="modal-foot"><slot name="footer" /></div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
