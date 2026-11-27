<script setup lang="ts">
import { ref, computed } from 'vue';
import Icon from './Icon.vue';
const props = defineProps<{ modelValue: string[]; placeholder?: string; suggestions?: string[] }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: string[]): void }>();
const draft = ref('');
const focused = ref(false);
const suggested = computed(() => {
  const cur = props.suggestions || [];
  const q = draft.value.trim().toLowerCase();
  return cur.filter((s) => !(props.modelValue || []).includes(s) && (!q || s.toLowerCase().includes(q))).slice(0, 8);
});
function add() {
  const v = draft.value.trim().replace(/^#/, '');
  if (v && !(props.modelValue || []).includes(v)) emit('update:modelValue', [...(props.modelValue || []), v]);
  draft.value = '';
}
function addSuggestion(s: string) {
  if (!(props.modelValue || []).includes(s)) emit('update:modelValue', [...(props.modelValue || []), s]);
  draft.value = '';
}
function remove(tag: string) { emit('update:modelValue', (props.modelValue || []).filter((x) => x !== tag)); }
function onBlur() { setTimeout(() => (focused.value = false), 150); }
</script>

<template>
  <div class="tag-input">
    <span v-for="tag in modelValue || []" :key="tag" class="tag accent">
      {{ tag }}
      <button type="button" @click="remove(tag)"><Icon name="x" :size="11" /></button>
    </span>
    <input v-model="draft" :placeholder="placeholder || '回车添加标签'" @focus="focused = true" @blur="onBlur" @keydown.enter.prevent="add" @keydown.,.prevent="add" />
    <div v-if="focused && suggested.length" class="tag-suggest">
      <button v-for="s in suggested" :key="s" type="button" @mousedown.prevent="addSuggestion(s)"># {{ s }}</button>
    </div>
  </div>
</template>
<style scoped>
.tag-input { position: relative; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-height: 38px; padding: 5px 9px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); }
.tag-input:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px rgb(var(--accent-rgb) / .12); }
.tag-input .tag { height: 23px; gap: 4px; }
.tag-input .tag button { display: grid; place-items: center; border: 0; background: transparent; color: inherit; padding: 0; opacity: .7; }
.tag-input .tag button:hover { opacity: 1; }
.tag-input input { flex: 1; min-width: 100px; border: 0; outline: 0; background: transparent; font-size: 12.5px; padding: 2px 4px; }
.tag-suggest { position: absolute; z-index: 6; top: calc(100% + 4px); left: 0; right: 0; max-height: 180px; overflow: auto; display: flex; flex-direction: column; gap: 2px; padding: 5px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.16); }
.tag-suggest button { text-align: left; border: 0; background: transparent; color: var(--text); padding: 6px 8px; border-radius: 7px; font-size: 12.5px; cursor: pointer; }
.tag-suggest button:hover { background: var(--surface-3); }
</style>
