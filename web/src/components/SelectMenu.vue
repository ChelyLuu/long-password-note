<script setup lang="ts">
import { ref, computed, nextTick, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import { t } from '../locales';
import type { SelectOption } from '../types';

const props = withDefaults(defineProps<{
  modelValue: string;
  options: SelectOption[];
  placeholder?: string;
  size?: 'sm' | 'md';
  icon?: string;
  disabled?: boolean;
  ariaLabel?: string;
  align?: 'left' | 'right';
}>(), { placeholder: '', size: 'md', align: 'left' });

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'change', value: string): void;
}>();

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const up = ref(false);
const activeIndex = ref(-1);
const panelStyle = ref<Record<string, string>>({});

const selected = computed(() => props.options.find((o) => o.value === props.modelValue));
const groups = computed(() => {
  const out: { label: string; items: (SelectOption & { index: number })[] }[] = [];
  props.options.forEach((option, index) => {
    const label = option.group || '';
    let bucket = out.find((g) => g.label === label);
    if (!bucket) { bucket = { label, items: [] }; out.push(bucket); }
    bucket.items.push({ ...option, index });
  });
  return out;
});
const enabledIndexes = computed(() => props.options
  .map((option, index) => (option.disabled ? -1 : index))
  .filter((index) => index >= 0));

function place() {
  const el = trigger.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const gap = 6;
  const spaceBelow = window.innerHeight - r.bottom - 12;
  const spaceAbove = r.top - 12;
  up.value = spaceBelow < 200 && spaceAbove > spaceBelow;
  const width = Math.min(Math.max(r.width, 190), Math.max(190, window.innerWidth - 24));
  const left = props.align === 'right' ? r.right - width : r.left;
  const maxHeight = Math.max(132, Math.min(320, up.value ? spaceAbove - 8 : spaceBelow - 8));
  panelStyle.value = {
    left: `${Math.max(10, Math.min(left, window.innerWidth - width - 10))}px`,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    '--enter-y': up.value ? '7px' : '-7px',
    ...(up.value ? { bottom: `${window.innerHeight - r.top + gap}px` } : { top: `${r.bottom + gap}px` })
  };
}

function scrollActiveIntoView() {
  nextTick(() => {
    panel.value?.querySelector<HTMLElement>(`[data-index="${activeIndex.value}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  });
}

function onDocDown(event: MouseEvent) {
  const target = event.target as Node;
  if (trigger.value?.contains(target) || panel.value?.contains(target)) return;
  closePanel();
}
function onViewportChange() { if (open.value) place(); }

function bind() {
  document.addEventListener('mousedown', onDocDown, true);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, true);
}
function unbind() {
  document.removeEventListener('mousedown', onDocDown, true);
  window.removeEventListener('resize', onViewportChange);
  window.removeEventListener('scroll', onViewportChange, true);
}

function openPanel() {
  if (props.disabled || open.value) return;
  open.value = true;
  const current = props.options.findIndex((o) => o.value === props.modelValue && !o.disabled);
  activeIndex.value = current >= 0 ? current : (enabledIndexes.value[0] ?? -1);
  bind();
  nextTick(() => { place(); scrollActiveIntoView(); });
}
function closePanel() {
  if (!open.value) return;
  open.value = false;
  unbind();
}
function toggle() { open.value ? closePanel() : openPanel(); }

function selectOption(option: SelectOption) {
  if (option.disabled) return;
  emit('update:modelValue', option.value);
  emit('change', option.value);
  closePanel();
  trigger.value?.focus();
}

function onKeydown(event: KeyboardEvent) {
  if (props.disabled) return;
  if (!open.value) {
    if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      openPanel();
    }
    return;
  }
  const list = enabledIndexes.value;
  const pos = list.indexOf(activeIndex.value);
  if (event.key === 'Escape') {
    event.preventDefault(); closePanel(); trigger.value?.focus();
  } else if (event.key === 'ArrowDown') {
    event.preventDefault();
    activeIndex.value = list[(pos + 1 + list.length) % list.length] ?? -1;
    scrollActiveIntoView();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    activeIndex.value = list[(pos - 1 + list.length) % list.length] ?? -1;
    scrollActiveIntoView();
  } else if (event.key === 'Home') {
    event.preventDefault(); activeIndex.value = list[0] ?? -1; scrollActiveIntoView();
  } else if (event.key === 'End') {
    event.preventDefault(); activeIndex.value = list[list.length - 1] ?? -1; scrollActiveIntoView();
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const option = props.options[activeIndex.value];
    if (option) selectOption(option);
  } else if (event.key === 'Tab') {
    closePanel();
  }
}

onUnmounted(() => { unbind(); });
</script>

<template>
  <div class="select-menu" :class="[size, { open, disabled }]">
    <button ref="trigger" type="button" class="select-trigger" :disabled="disabled"
      :aria-label="ariaLabel" :title="selected?.label || placeholder"
      aria-haspopup="listbox" :aria-expanded="open" @click="toggle" @keydown="onKeydown">
      <span v-if="selected?.icon || icon" class="sm-icon-tile">
        <Icon :name="selected?.icon || icon || 'chevronDown'" :size="size === 'sm' ? 13 : 14"
          :style="selected?.color ? { color: selected.color } : undefined" />
      </span>
      <span class="sm-label" :class="{ placeholder: !selected }">{{ selected?.label || placeholder }}</span>
      <span class="sm-caret"><Icon name="chevronDown" :size="size === 'sm' ? 12 : 13" /></span>
    </button>

    <Teleport to="body">
      <Transition name="dropdown">
        <div v-if="open" ref="panel" class="dropdown-panel" :class="{ up }" :style="panelStyle" role="listbox" @mousedown.stop>
          <div class="dropdown-scroll">
            <template v-for="group in groups" :key="group.label || '_default'">
              <div v-if="group.label" class="dropdown-group">{{ group.label }}</div>
              <button v-for="option in group.items" :key="option.value" type="button" class="dropdown-option"
                :data-index="option.index"
                :class="{ active: option.value === modelValue, focused: option.index === activeIndex, disabled: option.disabled }"
                role="option" :aria-selected="option.value === modelValue" @click="selectOption(option)"
                @mouseenter="activeIndex = option.index">
                <span v-if="option.icon" class="do-icon" :class="{ active: option.value === modelValue }">
                  <Icon :name="option.icon" :size="14" :style="option.color ? { color: option.color } : undefined" />
                </span>
                <span class="do-main">
                  <span class="do-label">{{ option.label }}</span>
                  <span v-if="option.description" class="do-desc">{{ option.description }}</span>
                </span>
                <span v-if="option.value === modelValue" class="do-check"><Icon name="check" :size="11" /></span>
              </button>
            </template>
            <div v-if="!options.length" class="dropdown-empty">{{ t('c.empty') }}</div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
