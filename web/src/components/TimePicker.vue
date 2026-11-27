<script setup lang="ts">
import { ref, computed, watch, nextTick, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import TimeColumns from './TimeColumns.vue';
import { t } from '../locales';

// 统一风格的「时:分」下拉选择器（用于自动备份执行时间等 HH:mm 场景）。
const props = withDefaults(defineProps<{ modelValue?: string; placeholder?: string }>(), { placeholder: '03:00' });
const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'change', value: string): void;
}>();

const p2 = (n: number) => String(n).padStart(2, '0');
function normalize(v?: string): string {
  const m = /(\d{1,2}):(\d{2})/.exec(v || '');
  return m ? `${p2(Math.min(23, Number(m[1])))}:${p2(Math.min(59, Number(m[2])))}` : '';
}
const display = computed(() => normalize(props.modelValue) || props.placeholder);
const innerValue = computed(() => normalize(props.modelValue) || normalize(props.placeholder) || '03:00');

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const up = ref(false);
const panelStyle = ref<Record<string, string>>({});

function place() {
  const el = trigger.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const safe = 8;
  const gap = 6;
  const width = Math.min(216, Math.max(168, window.innerWidth - 20));
  const panelH = panel.value?.offsetHeight || 268;
  const spaceBelow = window.innerHeight - r.bottom - gap - safe;
  const spaceAbove = r.top - gap - safe;
  up.value = spaceBelow < panelH && spaceAbove > spaceBelow;

  const left = Math.max(safe, Math.min(r.left, window.innerWidth - width - safe));
  let top = up.value ? r.top - gap - panelH : r.bottom + gap;
  const maxTop = window.innerHeight - panelH - safe;
  if (top < safe) { top = safe; up.value = false; }
  else if (top > maxTop) top = Math.max(safe, maxTop);

  panelStyle.value = {
    left: `${left}px`,
    width: `${width}px`,
    top: `${top}px`,
    '--enter-y': up.value ? '7px' : '-7px'
  };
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
  if (open.value) return;
  open.value = true;
  bind();
  nextTick(() => { place(); requestAnimationFrame(place); });
}
function closePanel() {
  if (!open.value) return;
  open.value = false;
  unbind();
  trigger.value?.focus();
}
function toggle() { open.value ? closePanel() : openPanel(); }

function emitValue(value: string) {
  emit('update:modelValue', value);
  emit('change', value);
}
function onPick(value: string) {
  const m = /(\d{1,2}):(\d{2})/.exec(value || '');
  if (!m) return;
  emitValue(`${p2(Math.min(23, Number(m[1])))}:${p2(Math.min(59, Number(m[2])))}`);
}
function setNow() {
  const n = new Date();
  emitValue(`${p2(n.getHours())}:${p2(n.getMinutes())}`);
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) { event.preventDefault(); closePanel(); }
}

watch(open, (v) => { if (v) nextTick(place); });
onUnmounted(unbind);
</script>

<template>
  <div class="select-menu tp" :class="{ open }">
    <button ref="trigger" type="button" class="select-trigger tp-trigger" :aria-label="t('sy.backupTime')"
      aria-haspopup="dialog" :aria-expanded="open" @click="toggle" @keydown="onKeydown">
      <span class="sm-icon-tile"><Icon name="clock" :size="14" /></span>
      <span class="sm-label tp-value">{{ display }}</span>
      <span class="sm-caret"><Icon name="chevronDown" :size="13" /></span>
    </button>

    <Teleport to="body">
      <Transition name="dropdown">
        <div v-if="open" ref="panel" class="dropdown-panel tp-panel" :class="{ up }" :style="panelStyle"
          role="dialog" @mousedown.stop>
          <div class="tp-head">
            <span class="tp-chip">{{ display }}</span>
            <button type="button" class="dp-now" @click="setNow">{{ t('c.now') }}</button>
            <button type="button" class="dp-time-done" @click="closePanel">{{ t('c.confirm') }}</button>
          </div>
          <TimeColumns :model-value="innerValue" :with-seconds="false" @update:model-value="onPick" />
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
