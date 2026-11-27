<script setup lang="ts">
import { ref } from 'vue';
import Icon from './Icon.vue';
import SelectMenu from './SelectMenu.vue';
import { t } from '../locales';
import type { LabelItem, SelectOption } from '../types';

const props = defineProps<{
  modelValue: LabelItem[];
  options: SelectOption[];
  placeholder?: string;
  defaultIcon?: string;
}>();
const emit = defineEmits<{
  (e: 'update:modelValue', v: LabelItem[]): void;
  (e: 'change'): void;
}>();

const newVal = ref('');
const newIcon = ref(props.defaultIcon || 'folder');

function emitAll(next: LabelItem[]) { emit('update:modelValue', next); emit('change'); }
function add() {
  const v = newVal.value.trim();
  if (!v || props.modelValue.some((i) => i.value === v)) { newVal.value = ''; return; }
  emitAll([...props.modelValue, { value: v, icon: newIcon.value || 'folder' }]);
  newVal.value = ''; newIcon.value = props.defaultIcon || 'folder';
}
function remove(i: number) { const next = props.modelValue.slice(); next.splice(i, 1); emitAll(next); }
function setIcon(i: number, icon: string) { const next = props.modelValue.slice(); next[i] = { ...next[i], icon }; emitAll(next); }
</script>

<template>
  <div class="tag-editor">
    <div v-for="(it, i) in modelValue" :key="i" class="tag-edit-row">
      <SelectMenu class="label-icon" :model-value="it.icon" :options="options" :aria-label="t('c.icon')" @update:model-value="(v) => setIcon(i, v as string)" />
      <input v-model="it.value" class="input" :placeholder="placeholder" @change="$emit('change')" />
      <button class="icon-btn sm" style="color:var(--red)" :title="t('c.delete')" @click="remove(i)"><Icon name="trash" :size="15" /></button>
    </div>
    <div class="tag-edit-add">
      <input v-model="newVal" class="input" :placeholder="placeholder" @keydown.enter.prevent="add" />
      <SelectMenu class="label-icon" :model-value="newIcon" :options="options" :aria-label="t('c.icon')" @update:model-value="(v) => (newIcon = v as string)" />
      <button class="btn" @click="add"><Icon name="plus" /> {{ t('c.add') }}</button>
    </div>
  </div>
</template>
