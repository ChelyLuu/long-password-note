<script setup lang="ts">
import { reactive, ref } from 'vue';
import Icon from './Icon.vue';
import SelectMenu from './SelectMenu.vue';
import Modal from './Modal.vue';
import { t } from '../locales';
import { confirm, toast } from '../state';
import type { LabelItem, SelectOption } from '../types';

const props = defineProps<{
  modelValue: LabelItem[];
  options: SelectOption[];
  title: string;
  hint?: string;
  placeholder?: string;
  defaultIcon?: string;
}>();
const emit = defineEmits<{
  (e: 'update:modelValue', v: LabelItem[]): void;
  (e: 'change'): void;
}>();

const open = ref(false);
const editing = ref(-1);
const form = reactive({ value: '', icon: props.defaultIcon || 'tag' });
const fallbackIcon = () => props.defaultIcon || 'tag';

function openAdd() {
  editing.value = -1;
  form.value = '';
  form.icon = fallbackIcon();
  open.value = true;
}
function openEdit(i: number) {
  const it = props.modelValue[i];
  if (!it) return;
  editing.value = i;
  form.value = it.value;
  form.icon = it.icon || fallbackIcon();
  open.value = true;
}
function commit(next: LabelItem[]) {
  emit('update:modelValue', next);
  emit('change');
}
function save() {
  const v = form.value.trim();
  if (!v) return;
  const icon = form.icon || fallbackIcon();
  const dup = props.modelValue.some((it, i) => it.value.toLowerCase() === v.toLowerCase() && i !== editing.value);
  if (dup) { toast(t('set.duplicate'), 'error'); return; }
  const next = props.modelValue.slice();
  if (editing.value < 0) next.push({ value: v, icon });
  // 编辑时保留原有 id：服务端靠 id 识别改名，丢了 id 就无法级联更新历史
  else next[editing.value] = { ...props.modelValue[editing.value], value: v, icon };
  open.value = false;
  commit(next);
}
async function remove(i: number) {
  const it = props.modelValue[i];
  if (!it) return;
  if (!(await confirm(t('c.delete'), it.value, true))) return;
  const next = props.modelValue.slice();
  next.splice(i, 1);
  commit(next);
}
</script>

<template>
  <div>
    <div class="section-title mt-18">
      <span>{{ title }}</span>
      <button class="btn sm" @click="openAdd"><Icon name="plus" :size="14" /> {{ t('c.add') }}</button>
    </div>
    <p v-if="hint" class="field-hint" style="margin-top:-4px;margin-bottom:12px">{{ hint }}</p>
    <div class="tag-list">
      <div v-for="(it, i) in modelValue" :key="it.id || i" class="tag-chip">
        <span class="tag-chip-icon"><Icon :name="it.icon || defaultIcon || 'tag'" :size="14" /></span>
        <span class="tag-chip-name">{{ it.value }}</span>
        <span class="tag-chip-actions">
          <button type="button" class="tag-btn" :title="t('c.edit')" @click="openEdit(i)"><Icon name="pencil" :size="12" /></button>
          <button type="button" class="tag-btn danger" :title="t('c.delete')" @click="remove(i)"><Icon name="trash" :size="12" /></button>
        </span>
      </div>
      <span v-if="!modelValue.length" class="field-hint">{{ t('c.empty') }}</span>
    </div>

    <Modal :open="open" :title="editing < 0 ? t('set.addLabel') : t('set.editLabel')" @close="open = false">
      <div class="field">
        <label class="field-label">{{ t('c.icon') }}</label>
        <SelectMenu v-model="form.icon" :options="options" :aria-label="t('c.icon')" />
      </div>
      <div class="field mt-16">
        <label class="field-label">{{ t('c.name') }}</label>
        <input v-model="form.value" class="input" :placeholder="placeholder" @keydown.enter.prevent="save" />
      </div>
      <template #footer>
        <div class="modal-actions">
          <button class="btn" @click="open = false">{{ t('c.cancel') }}</button>
          <button class="btn primary" :disabled="!form.value.trim()" @click="save"><Icon name="check" /> {{ t('c.save') }}</button>
        </div>
      </template>
    </Modal>
  </div>
</template>
