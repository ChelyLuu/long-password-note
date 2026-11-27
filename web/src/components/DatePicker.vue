<script setup lang="ts">
import { ref, computed, watch, nextTick, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import TimeColumns from './TimeColumns.vue';
import { locale, t } from '../locales';

const props = withDefaults(defineProps<{
  modelValue: string;
  placeholder?: string;
  size?: 'sm' | 'md';
  clearable?: boolean;
  withTime?: boolean;
}>(), { placeholder: '', size: 'md', clearable: false, withTime: false });

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'change', value: string): void;
}>();

const p2 = (n: number) => String(n).padStart(2, '0');
const toKey = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
function datePartOf(v: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v || '');
  return m ? m[1] : '';
}
function timePartOf(v: string): [number, number, number] | null {
  const m = /(\d{2}):(\d{2})(?::(\d{2}))?/.exec((v || '').split(' ')[1] || '');
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}
function parseKey(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
const clamp = (v: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isNaN(n) ? min : Math.min(max, Math.max(min, Math.round(n)));
};

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const up = ref(false);
const timeOpen = ref(false);
const panelStyle = ref<Record<string, string>>({});
const pendingDate = ref('');

const now = new Date();
const todayKey = toKey(now);
const datePart = computed(() => datePartOf(props.modelValue));
const selected = computed(() => parseKey(datePart.value));
const activeKey = computed(() => pendingDate.value || datePart.value);
const viewYear = ref(now.getFullYear());
const viewMonth = ref(now.getMonth());
const hh = ref(timePartOf(props.modelValue)?.[0] ?? now.getHours());
const mm = ref(timePartOf(props.modelValue)?.[1] ?? now.getMinutes());
const ss = ref(timePartOf(props.modelValue)?.[2] ?? now.getSeconds());

const display = computed(() => {
  if (!props.modelValue) return props.placeholder;
  if (props.withTime && /^\d{4}-\d{2}-\d{2}$/.test(props.modelValue)) return `${props.modelValue} 00:00:00`;
  return props.modelValue;
});

const weekLabels = computed(() => {
  const base = new Date(2023, 0, 1); // 周日
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base); d.setDate(1 + i);
    return d.toLocaleDateString(locale.value, { weekday: 'narrow' });
  });
});

interface DayCell { key: string; day: number; outside: boolean; today: boolean; active: boolean }
const cells = computed<DayCell[]>(() => {
  const first = new Date(viewYear.value, viewMonth.value, 1);
  const start = first.getDay();
  const daysInMonth = new Date(viewYear.value, viewMonth.value + 1, 0).getDate();
  const prevMonthDays = new Date(viewYear.value, viewMonth.value, 0).getDate();
  const out: DayCell[] = [];
  const cur = activeKey.value;
  for (let i = start - 1; i >= 0; i--) {
    const day = prevMonthDays - i;
    const k = toKey(new Date(viewYear.value, viewMonth.value - 1, day));
    out.push({ key: k, day, outside: true, today: k === todayKey, active: k === cur });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const k = toKey(new Date(viewYear.value, viewMonth.value, day));
    out.push({ key: k, day, outside: false, today: k === todayKey, active: k === cur });
  }
  let next = 1;
  while (out.length < 42) {
    const d = new Date(viewYear.value, viewMonth.value + 1, next++);
    const k = toKey(d);
    out.push({ key: k, day: d.getDate(), outside: true, today: k === todayKey, active: k === cur });
  }
  return out;
});

watch(open, (v) => {
  if (!v) return;
  pendingDate.value = datePart.value;
  const base = selected.value || new Date();
  viewYear.value = base.getFullYear();
  viewMonth.value = base.getMonth();
  const tp = timePartOf(props.modelValue);
  if (tp) { [hh.value, mm.value, ss.value] = tp; }
  else { const n = new Date(); hh.value = n.getHours(); mm.value = n.getMinutes(); ss.value = n.getSeconds(); }
});

watch(() => props.modelValue, (v) => {
  if (!props.withTime || open.value) return;
  const tp = timePartOf(v);
  if (tp) { [hh.value, mm.value, ss.value] = tp; }
});

function timeSuffix() { return `${p2(clamp(hh.value, 0, 23))}:${p2(clamp(mm.value, 0, 59))}:${p2(clamp(ss.value, 0, 59))}`; }
function compose(dateKey: string) { return props.withTime ? `${dateKey} ${timeSuffix()}` : dateKey; }

function place() {
  const el = trigger.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const safe = 8;
  const width = Math.min(272, Math.max(180, window.innerWidth - 20));
  const gap = 6;
  // 优先用面板实际渲染高度，未挂载时回退估算，避免固定估算与实际高度不符导致溢出
  const panelH = panel.value?.offsetHeight || (props.withTime ? 336 : 296);
  const spaceBelow = window.innerHeight - r.bottom - gap - safe;
  const spaceAbove = r.top - gap - safe;
  up.value = spaceBelow < panelH && spaceAbove > spaceBelow;

  const left = Math.max(safe, Math.min(r.left, window.innerWidth - width - safe));

  // 统一用 top 定位，并在视口内垂直夹取：上方空间不足时贴顶，保证面板完整可见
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
function openPanel() { if (open.value) return; timeOpen.value = false; open.value = true; bind(); nextTick(() => { place(); requestAnimationFrame(place); }); }
function closePanel() { if (!open.value) return; open.value = false; timeOpen.value = false; unbind(); }
function toggle() { open.value ? closePanel() : openPanel(); }

function prevMonth() { if (viewMonth.value === 0) { viewMonth.value = 11; viewYear.value--; } else viewMonth.value--; }
function nextMonth() { if (viewMonth.value === 11) { viewMonth.value = 0; viewYear.value++; } else viewMonth.value++; }
function choose(dateKey: string) {
  pendingDate.value = dateKey;
  const d = parseKey(dateKey);
  if (d && (d.getFullYear() !== viewYear.value || d.getMonth() !== viewMonth.value)) {
    viewYear.value = d.getFullYear();
    viewMonth.value = d.getMonth();
  }
}
function confirmDate() {
  const key = pendingDate.value || datePart.value || toKey(new Date());
  const value = compose(key);
  emit('update:modelValue', value);
  emit('change', value);
  closePanel();
  trigger.value?.focus();
}
function goToday() {
  const n = new Date();
  viewYear.value = n.getFullYear();
  viewMonth.value = n.getMonth();
  if (props.withTime) { hh.value = n.getHours(); mm.value = n.getMinutes(); ss.value = n.getSeconds(); }
  choose(toKey(n));
}
// 时间值以 HH:mm:ss 形式提供给三列选择器展示与回填
const timeValue = computed(() =>
  `${p2(clamp(hh.value, 0, 23))}:${p2(clamp(mm.value, 0, 59))}:${p2(clamp(ss.value, 0, 59))}`
);
function onTimeModel(value: string) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})/.exec(value || '');
  if (!m) return;
  hh.value = Number(m[1]);
  mm.value = Number(m[2]);
  ss.value = Number(m[3]);
}
function setNowTime() {
  const n = new Date();
  hh.value = n.getHours(); mm.value = n.getMinutes(); ss.value = n.getSeconds();
}
function clear() { emit('update:modelValue', ''); emit('change', ''); closePanel(); }
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) { event.preventDefault(); closePanel(); trigger.value?.focus(); }
}
onUnmounted(unbind);
</script>

<template>
  <div class="select-menu dp" :class="[size, { open }]">
    <button ref="trigger" type="button" class="select-trigger" :aria-label="placeholder"
      aria-haspopup="dialog" :aria-expanded="open" :title="display" @click="toggle" @keydown="onKeydown">
      <span class="sm-icon-tile"><Icon name="calendar" :size="size === 'sm' ? 13 : 14" /></span>
      <span class="sm-label" :class="{ placeholder: !modelValue }">{{ display }}</span>
      <span class="sm-caret"><Icon name="chevronDown" :size="size === 'sm' ? 12 : 13" /></span>
    </button>

    <Teleport to="body">
      <Transition name="dropdown">
        <div v-if="open" ref="panel" class="dropdown-panel dp-panel" :class="{ up }" :style="panelStyle" role="dialog" @mousedown.stop>
          <div class="dp-head">
            <button type="button" class="dp-nav" :aria-label="t('c.prev')" @click="prevMonth"><Icon name="chevronLeft" :size="15" /></button>
            <div class="dp-title">{{ viewYear }} 年 {{ viewMonth + 1 }} 月</div>
            <button type="button" class="dp-nav" :aria-label="t('c.next')" @click="nextMonth"><Icon name="chevronRight" :size="15" /></button>
          </div>
          <div class="dp-week"><span v-for="(w, i) in weekLabels" :key="i">{{ w }}</span></div>
          <div class="dp-grid">
            <button v-for="c in cells" :key="c.key" type="button" class="dp-day"
              :class="{ outside: c.outside, today: c.today, active: c.active }" @click="choose(c.key)">
              {{ c.day }}
            </button>
          </div>
          <div class="dp-actions">
            <button v-if="withTime" type="button" class="dp-time-chip" :class="{ active: timeOpen }" @click="timeOpen = !timeOpen">
              <span class="dp-time-txt">{{ timeValue }}</span><Icon name="clock" :size="13" />
            </button>
            <span class="spacer" />
            <button type="button" class="dp-today" @click="goToday">{{ t('c.today') }}</button>
            <button type="button" class="dp-confirm" @click="confirmDate">{{ t('c.confirm') }}</button>
            <button v-if="clearable" type="button" class="dp-clear" @click="clear">{{ t('c.clear') }}</button>
          </div>
          <Transition name="dropdown">
            <div v-if="withTime && timeOpen" class="dp-time-pop">
              <div class="dp-time-head">
                <span class="dp-time-value">{{ timeValue }}</span>
                <button type="button" class="dp-now" @click="setNowTime">{{ t('c.now') }}</button>
                <button type="button" class="dp-time-done" @click="timeOpen = false">{{ t('c.confirm') }}</button>
              </div>
              <TimeColumns :model-value="timeValue" @update:model-value="onTimeModel" />
            </div>
          </Transition>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
