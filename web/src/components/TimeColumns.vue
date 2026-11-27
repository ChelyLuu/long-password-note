<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';

// 滚动选择器，供 DatePicker 的时间区与其它需要统一时间样式的场景复用。
// withSeconds=false 时仅显示「时 / 分」两列（如自动备份执行时间 HH:mm）。
const props = defineProps<{ modelValue: string; withSeconds?: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>();

const showSeconds = computed(() => props.withSeconds !== false);

const p2 = (n: number) => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);
const SECONDS = Array.from({ length: 60 }, (_, i) => i);

function parse(v: string): [number, number, number] {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(v || '');
  if (!m) {
    const n = new Date();
    return [n.getHours(), n.getMinutes(), n.getSeconds()];
  }
  return [Math.min(23, Number(m[1])), Math.min(59, Number(m[2])), Math.min(59, Number(m[3] || 0))];
}
const sel = computed(() => parse(props.modelValue));

const hCol = ref<HTMLElement | null>(null);
const mCol = ref<HTMLElement | null>(null);
const sCol = ref<HTMLElement | null>(null);

function center(col: HTMLElement | null, idx: number) {
  if (!col) return;
  const item = col.children[idx] as HTMLElement | undefined;
  if (!item) return;
  col.scrollTo({ top: item.offsetTop - col.clientHeight / 2 + item.offsetHeight / 2, behavior: 'smooth' });
}
function recenter() {
  const [h, m, s] = sel.value;
  nextTick(() => {
    center(hCol.value, h);
    center(mCol.value, m);
    if (showSeconds.value) center(sCol.value, s);
  });
}
function pick(kind: 'h' | 'm' | 's', v: number) {
  const [h, m, s] = sel.value;
  const next = kind === 'h' ? [v, m, s] : kind === 'm' ? [h, v, s] : [h, m, v];
  emit('update:modelValue', `${p2(next[0])}:${p2(next[1])}:${p2(next[2])}`);
}

watch(() => props.modelValue, recenter, { flush: 'post' });
onMounted(recenter);
</script>

<template>
  <div class="tcols" :class="{ two: !showSeconds }">
    <div ref="hCol" class="tcol" role="listbox" aria-label="hour">
      <button v-for="v in HOURS" :key="v" type="button" class="tcol-item" role="option"
        :aria-selected="v === sel[0]" :class="{ active: v === sel[0] }" @click="pick('h', v)">{{ p2(v) }}</button>
    </div>
    <div ref="mCol" class="tcol" role="listbox" aria-label="minute">
      <button v-for="v in MINUTES" :key="v" type="button" class="tcol-item" role="option"
        :aria-selected="v === sel[1]" :class="{ active: v === sel[1] }" @click="pick('m', v)">{{ p2(v) }}</button>
    </div>
    <div v-if="showSeconds" ref="sCol" class="tcol" role="listbox" aria-label="second">
      <button v-for="v in SECONDS" :key="v" type="button" class="tcol-item" role="option"
        :aria-selected="v === sel[2]" :class="{ active: v === sel[2] }" @click="pick('s', v)">{{ p2(v) }}</button>
    </div>
  </div>
</template>
