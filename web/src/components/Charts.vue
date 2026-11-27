<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  kind: 'line' | 'donut' | 'bar';
  data: { name?: string; date?: string; label?: string; value: number; color?: string; amount?: number }[];
  showValues?: boolean;
  /** 折线图是否绘制 X 轴日期标签 */
  xLabels?: boolean;
  /** 折线图是否绘制日均参考线 */
  showAverage?: boolean;
  /** 日均参考线文案（由调用方传入以适配多语言） */
  averageLabel?: string;
  /** 数值单位（默认人民币；计数类图表可传空字符串） */
  unit?: string;
}>(), { showValues: false, xLabels: true, showAverage: false, averageLabel: '', unit: '¥' });

const PALETTE = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444', '#14b8a6'];
const gid = 'g' + Math.random().toString(36).slice(2, 8);

/* ---------- 折线图几何（宽度随容器自适应，不再横向滚动） ---------- */
const AXIS_H = 20;   // 底部日期标签带高度
const PAD_T = 26;    // 顶部留白，给峰值数值文字
const PAD_R = 14;    // 右侧留白
const COMPACT_W = 480;

/* 容器宽度测量：桌面铺满卡片，手机按可用宽度压缩点距 */
const box = ref<HTMLElement | null>(null);
const svg = ref<SVGSVGElement | null>(null);
const boxWidth = ref(0);
let ro: ResizeObserver | undefined;
const measure = () => { boxWidth.value = Math.floor(box.value?.clientWidth || 0); };

onMounted(() => {
  measure();
  if (!box.value) return;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(measure);
    ro.observe(box.value);
  } else {
    window.addEventListener('resize', measure);
  }
});
onBeforeUnmount(() => {
  ro?.disconnect();
  ro = undefined;
  window.removeEventListener('resize', measure);
  window.clearTimeout(hideTimer);
});

const n = computed(() => props.data.length);
const compact = computed(() => boxWidth.value > 0 && boxWidth.value < COMPACT_W);
const W = computed(() => Math.max(180, boxWidth.value || 600));
const plotH = computed(() => (compact.value ? 136 : 158));
const svgH = computed(() => plotH.value + AXIS_H);
const gutter = computed(() => (compact.value ? 36 : 46));
const plotL = computed(() => gutter.value);
const plotR = computed(() => Math.max(plotL.value + 1, W.value - PAD_R));
const plotW = computed(() => plotR.value - plotL.value);
const plotB = computed(() => plotH.value);

/* ---------- Y 轴刻度：把最大值向上取整到「好看」的刻度 ---------- */
const rawMax = computed(() => Math.max(0, ...props.data.map((d) => Number(d.value) || 0)));
const hasValues = computed(() => rawMax.value > 0);
function niceNum(v: number) {
  if (!(v > 0)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * pow;
}
const yScale = computed(() => {
  if (!hasValues.value) return { top: 1, ticks: [0, 1] };
  const step = niceNum(rawMax.value / 4);
  return { top: step * 4, ticks: [0, step, step * 2, step * 3, step * 4] };
});
const yTicks = computed(() => {
  if (!hasValues.value) return [];
  return yScale.value.ticks.map((v) => ({ v, y: plotB.value - (v / yScale.value.top) * (plotB.value - PAD_T) }));
});

/* ---------- 数据点 ---------- */
const points = computed(() => {
  const count = n.value;
  if (!count) return [];
  const span = plotW.value;
  return props.data.map((d, i) => {
    const v = Number(d.value) || 0;
    return {
      i,
      x: count === 1 ? (plotL.value + plotR.value) / 2 : plotL.value + (i * span) / (count - 1),
      y: plotB.value - Math.min(1, v / yScale.value.top) * (plotB.value - PAD_T),
      v
    };
  });
});
const pointGap = computed(() => (n.value > 1 ? plotW.value / (n.value - 1) : plotW.value));
/* 点距足够时才画圆点；月末 31 天在手机上只保留峰值与选中点，避免糊成一片 */
const showDots = computed(() => n.value > 0 && (n.value <= 16 || pointGap.value >= 12));

/* 单调三次样条：曲线更顺滑，且不会出现高于峰值或低于 0 的过冲 */
function smoothPath(pts: { x: number; y: number }[]) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  const slopes: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) slopes.push((pts[i + 1].y - pts[i].y) / (pts[i + 1].x - pts[i].x));
  const t: number[] = new Array(pts.length);
  t[0] = slopes[0];
  t[pts.length - 1] = slopes[slopes.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      t[i] = 0;
    } else {
      const avg = (slopes[i - 1] + slopes[i]) / 2;
      const lim = 3 * Math.min(Math.abs(slopes[i - 1]), Math.abs(slopes[i]));
      t[i] = Math.sign(avg) * Math.min(Math.abs(avg), lim);
    }
  }
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = (pts[i + 1].x - pts[i].x) / 3;
    d += ` C ${(pts[i].x + dx).toFixed(1)} ${(pts[i].y + t[i] * dx).toFixed(1)}`
      + ` ${(pts[i + 1].x - dx).toFixed(1)} ${(pts[i + 1].y - t[i + 1] * dx).toFixed(1)}`
      + ` ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}
const linePath = computed(() => smoothPath(points.value));
const areaPath = computed(() => {
  const p = points.value;
  if (p.length < 2) return '';
  return `${linePath.value} L ${p[p.length - 1].x.toFixed(1)} ${plotB.value} L ${p[0].x.toFixed(1)} ${plotB.value} Z`;
});
/* 数据签名：月份/筛选变化时重放一次绘制动画 */
const dataKey = computed(() => props.data.map((d) => `${Number(d.value) || 0}`).join('|'));

const label = (d: any) => d.label || d.name || (d.date ? d.date.slice(5) : '');
const fmtNum = (v: number) => Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const valueText = (v: number) => `${props.unit}${fmtNum(v)}`;
const trimNum = (v: number) => String(Math.round(v * 10) / 10);
/* 轴刻度用紧凑写法，避免 ¥12,000 这类长文本挤占绘图区 */
const axisText = (v: number) => {
  if (!v) return '0';
  if (v >= 1e8) return `${trimNum(v / 1e8)}亿`;
  if (v >= 1e4) return `${trimNum(v / 1e4)}万`;
  return fmtNum(v);
};

/* ---------- 峰值 / 日均 ---------- */
const peak = computed(() => {
  let idx = -1;
  let val = 0;
  props.data.forEach((d, i) => {
    const v = Number(d.value) || 0;
    if (v > val) { val = v; idx = i; }
  });
  return idx >= 0 ? { i: idx, v: val } : null;
});
const peakPoint = computed(() => (peak.value ? points.value[peak.value.i] : null));
const avg = computed(() => {
  if (!props.data.length) return 0;
  return props.data.reduce((s, d) => s + (Number(d.value) || 0), 0) / props.data.length;
});
const avgY = computed(() => plotB.value - Math.min(1, avg.value / yScale.value.top) * (plotB.value - PAD_T));

/* ---------- 数值标签：按点距抽稀，峰值与月末优先保留 ---------- */
const anchorAt = (i: number) => (n.value === 1 ? 'middle' : i === 0 ? 'start' : i === n.value - 1 ? 'end' : 'middle');
const valueLabels = computed(() => {
  if (!props.showValues || !n.value) return [];
  const gap = Math.max(1, pointGap.value);
  const step = Math.max(1, Math.ceil(54 / gap));
  const picks: number[] = [];
  for (let i = 0; i < n.value; i += step) picks.push(i);
  const last = n.value - 1;
  if (picks[picks.length - 1] !== last) {
    if (picks.length > 1 && (last - picks[picks.length - 1]) * gap < 44) picks.pop();
    picks.push(last);
  }
  const chosen = picks.filter((i) => step === 1 || (Number(props.data[i]?.value) || 0) > 0);
  const peakIdx = peak.value?.i ?? -1;
  if (peakIdx >= 0 && !chosen.includes(peakIdx)) {
    let nearestPos = -1;
    let nearest = Infinity;
    chosen.forEach((i, pos) => {
      const dist = Math.abs(points.value[i].x - points.value[peakIdx].x);
      if (dist < nearest) { nearest = dist; nearestPos = pos; }
    });
    if (nearest >= 34 || nearestPos < 0) chosen.push(peakIdx);
    else chosen[nearestPos] = peakIdx;
  }
  return chosen.sort((a, b) => a - b).map((i) => {
    const p = points.value[i];
    return { i, x: p.x, y: p.y - 9, text: valueText(p.v), peak: i === peakIdx, anchor: anchorAt(i) };
  });
});

/* ---------- X 轴日期标签 ---------- */
const labelItems = computed(() => {
  if (!props.xLabels || !n.value) return [];
  const maxLabels = Math.max(2, Math.floor(plotW.value / (compact.value ? 54 : 64)));
  const step = Math.max(1, Math.ceil(n.value / maxLabels));
  const idx: number[] = [];
  for (let i = 0; i < n.value; i += step) idx.push(i);
  const last = n.value - 1;
  if (idx[idx.length - 1] !== last) {
    if (idx.length > 1 && last - idx[idx.length - 1] < step * 0.6) idx.pop();
    idx.push(last);
  }
  return idx.map((i) => ({ i, x: points.value[i]?.x ?? plotL.value, text: label(props.data[i]), anchor: anchorAt(i) }));
});

/* ---------- 交互：桌面悬停 / 手机点按查看当日金额 ---------- */
const active = ref<number | null>(null);
let hideTimer: number | undefined;
const activePoint = computed(() => (active.value == null ? null : points.value[active.value] || null));
const tipX = computed(() => {
  const p = activePoint.value;
  if (!p) return 0;
  return Math.min(Math.max(p.x, 52), Math.max(52, W.value - 52));
});
const tipBelow = computed(() => (activePoint.value ? activePoint.value.y < 78 : false));
const tipLabel = computed(() => {
  const p = activePoint.value;
  if (!p) return '';
  return label(props.data[p.i]);
});
const ariaLabel = computed(() => {
  if (!props.data.length) return '';
  const first = label(props.data[0]);
  const last = label(props.data[props.data.length - 1]);
  return `${first} – ${last}, max ${valueText(rawMax.value)}`;
});
function onMove(e: PointerEvent) {
  if (!points.value.length) return;
  window.clearTimeout(hideTimer);
  const rect = svg.value?.getBoundingClientRect();
  if (!rect || !rect.width) return;
  const x = ((e.clientX - rect.left) / rect.width) * W.value;
  let best = 0;
  let nearest = Infinity;
  points.value.forEach((p, i) => {
    const dist = Math.abs(p.x - x);
    if (dist < nearest) { nearest = dist; best = i; }
  });
  active.value = best;
}
function onLeave(e: PointerEvent) {
  if (e.pointerType === 'touch') {
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => { active.value = null; }, 2200);
  } else {
    active.value = null;
  }
}
watch(() => props.data, () => { active.value = null; });

/* ---------- 环形图 ---------- */
const total = computed(() => props.data.reduce((s, d) => s + (Number(d.value) || 0), 0) || 1);
const R = 52, C = 2 * Math.PI * R;
const segments = computed(() => {
  let acc = 0;
  return props.data.map((d, i) => {
    const frac = (Number(d.value) || 0) / total.value;
    const seg = {
      color: d.color || PALETTE[i % PALETTE.length],
      dash: `${(frac * C).toFixed(2)} ${C}`,
      offset: (-acc * C).toFixed(2),
      name: label(d), value: d.value, amount: d.amount, pct: Math.round(frac * 100)
    };
    acc += frac;
    return seg;
  });
});

/* 图例金额符号：账户结余为负时显示减号（欠款），其余为正数 */
function legendSign(s: { amount?: number }) {
  return typeof s.amount === 'number' && s.amount < 0 ? '-' : '';
}
const max = computed(() => Math.max(1, ...props.data.map((d) => Number(d.value) || 0)));
</script>

<template>
  <div v-if="kind === 'line'" ref="box" class="chart-wrap">
    <div class="chart-plot">
      <svg ref="svg" class="chart-line" :width="W" :height="svgH" :viewBox="`0 0 ${W} ${svgH}`"
        :style="{ width: `${W}px`, height: `${svgH}px` }" role="img" :aria-label="ariaLabel">
        <defs>
          <linearGradient :id="gid" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" class="area-start" />
            <stop offset="100%" class="area-end" />
          </linearGradient>
        </defs>

        <!-- 网格 + Y 轴刻度 -->
        <g class="axis">
          <line v-for="t in yTicks" :key="`grid${t.v}`" class="grid-line" :class="{ base: t.v === 0 }"
            :x1="plotL" :y1="t.y" :x2="plotR" :y2="t.y" />
          <text v-for="t in yTicks" :key="`yt${t.v}`" class="axis-label" :x="plotL - 8" :y="t.y + 3.4" text-anchor="end">{{ axisText(t.v) }}</text>
        </g>

        <!-- 日均参考线 -->
        <g v-if="showAverage && hasValues && avg > 0">
          <line class="avg-line" :x1="plotL" :y1="avgY" :x2="plotR" :y2="avgY" />
          <text v-if="averageLabel" class="avg-label" :x="plotR" :y="avgY - 5" text-anchor="end">{{ averageLabel }} {{ valueText(avg) }}</text>
        </g>

        <!-- 面积 + 曲线 -->
        <path :key="`area-${dataKey}`" class="area" :d="areaPath" :fill="`url(#${gid})`" />
        <path :key="`line-${dataKey}`" class="stroke" :d="linePath" />

        <!-- 普通数据点 -->
        <circle v-for="p in points" v-show="showDots && p.v > 0" :key="`pt${p.i}`" class="pt"
          :cx="p.x" :cy="p.y" :r="compact ? 2.6 : 3.2" />

        <!-- 峰值高亮 -->
        <template v-if="peakPoint">
          <circle class="pt-halo" :cx="peakPoint.x" :cy="peakPoint.y" r="8" />
          <circle class="pt peak" :cx="peakPoint.x" :cy="peakPoint.y" r="4" />
        </template>

        <!-- 选中态（桌面悬停 / 手机点按） -->
        <g v-if="activePoint" class="cursor">
          <line class="cursor-line" :x1="activePoint.x" :y1="PAD_T" :x2="activePoint.x" :y2="plotB" />
          <circle class="pt active" :cx="activePoint.x" :cy="activePoint.y" r="5" />
        </g>

        <!-- 数值标签 -->
        <text v-for="v in valueLabels" :key="`val${v.i}`" class="pt-val" :class="{ peak: v.peak }"
          :x="v.x" :y="v.y" :text-anchor="v.anchor">{{ v.text }}</text>

        <!-- 日期标签 -->
        <text v-for="it in labelItems" :key="`xl${it.i}`" class="axis-label x-label" :x="it.x"
          :y="plotH + 14" :text-anchor="it.anchor">{{ it.text }}</text>

        <!-- 手势层：透明矩形接收指针事件 -->
        <rect class="hit" :x="plotL" y="0" :width="plotW" :height="plotH"
          @pointermove="onMove" @pointerdown="onMove" @pointerleave="onLeave" @pointercancel="onLeave" />
      </svg>

      <div v-if="activePoint" class="chart-tip" :class="{ below: tipBelow }"
        :style="{ left: `${tipX}px`, top: `${activePoint.y}px` }">
        <span>{{ tipLabel }}</span>
        <b>{{ valueText(activePoint.v) }}</b>
      </div>
    </div>
  </div>

  <div v-else-if="kind === 'donut'" class="donut-wrap">
    <svg width="140" height="140" viewBox="0 0 140 140">
      <circle cx="70" cy="70" :r="R" fill="none" stroke="var(--surface-3)" stroke-width="17" />
      <g transform="rotate(-90 70 70)">
        <circle v-for="(s, i) in segments" :key="i" cx="70" cy="70" :r="R" fill="none" :stroke="s.color"
          stroke-width="17" :stroke-dasharray="s.dash" :stroke-dashoffset="s.offset" />
      </g>
      <text x="70" y="66" text-anchor="middle" fill="var(--text)" font-size="19" font-weight="700">{{ data.length }}</text>
      <text x="70" y="86" text-anchor="middle" fill="var(--text-3)" font-size="10">ITEMS</text>
    </svg>
    <div class="donut-legend">
      <div v-for="(s, i) in segments.slice(0, 6)" :key="i" class="lg">
        <i :style="{ background: s.color }" />
        <div class="lg-text">
          <span class="truncate">{{ s.name }}</span>
          <small>{{ s.pct }}%</small>
        </div>
        <b :class="{ pos: typeof s.amount === 'number' && s.amount > 0 }">{{ unit }}{{ legendSign(s) }}{{ fmtNum(Math.abs(s.amount ?? s.value)) }}</b>
      </div>
    </div>
  </div>

  <div v-else>
    <div v-for="(d, i) in data" :key="i" class="bar-row">
      <span class="truncate muted">{{ label(d) }}</span>
      <div class="bar-track"><div class="bar-fill" :style="{ width: `${Math.max(3, (d.value / max) * 100)}%`, background: d.color || PALETTE[i % PALETTE.length] }" /></div>
      <span class="bar-val">{{ d.value }}</span>
    </div>
  </div>
</template>
