<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Modal from './Modal.vue';
import Charts from './Charts.vue';
import Icon from './Icon.vue';
import EmptyState from './EmptyState.vue';
import { api } from '../api';
import { t } from '../locales';
import { toast } from '../state';
import { money, monthKey, monthLabel, toCSV, downloadText } from '../utils/format';
import type { LedgerReport } from '../types';

const props = defineProps<{
  open: boolean;
  month: string;
  bookId?: string;
  account?: string;
  scopeLabel?: string;
}>();
const emit = defineEmits<{ (e: 'close'): void }>();

const report = ref<LedgerReport | null>(null);
const loading = ref(false);
const failed = ref('');
/** 报表内独立浏览月份：只影响本次月报，不同步回记账页筛选 */
const viewMonth = ref(props.month || monthKey());
const isCurrentMonth = computed(() => viewMonth.value >= monthKey());

let seq = 0;
let debounce: number | undefined;

async function load() {
  const month = viewMonth.value;
  const my = ++seq;
  loading.value = true;
  failed.value = '';
  try {
    const q = new URLSearchParams({ month });
    if (props.bookId) q.set('bookId', props.bookId);
    if (props.account) q.set('account', props.account);
    const data = await api<LedgerReport>(`/api/ledger/report?${q.toString()}`);
    if (my !== seq) return;
    report.value = data;
  } catch (e: any) {
    if (my !== seq) return;
    failed.value = e?.message || String(e);
    report.value = null;
  }
  if (my === seq) loading.value = false;
}

function shiftMonth(n: number) {
  const [y, m] = viewMonth.value.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  if (n > 0 && next > monthKey()) return;
  viewMonth.value = next;
}
/** 连续翻月时防抖，配合 seq 丢弃过期响应 */
function scheduleLoad() {
  if (debounce) window.clearTimeout(debounce);
  debounce = window.setTimeout(load, 150);
}
watch(() => props.open, (v) => {
  if (!v) return;
  if (viewMonth.value === props.month) load();
  else viewMonth.value = props.month;
}, { immediate: true });
watch([viewMonth, () => props.bookId, () => props.account], () => {
  if (props.open) scheduleLoad();
});

// 弹窗打开时支持 ← / → 快速翻月，输入框聚焦时不拦截
function onKey(e: KeyboardEvent) {
  if (!props.open) return;
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); shiftMonth(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); shiftMonth(1); }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  if (debounce) window.clearTimeout(debounce);
});

// 打印时隐藏应用其余部分，只输出报表弹窗
watch(() => props.open, (v) => {
  document.body.classList.toggle('printing-report', v);
});
onBeforeUnmount(() => document.body.classList.remove('printing-report'));

const hasData = computed(() => !!report.value && report.value.totals.count > 0);
const barMax = computed(() => Math.max(1, ...(report.value?.daily || []).map((d) => Math.max(d.income, d.expense))));
const barHeight = (v: number) => `${Math.max(0, (Number(v) || 0) / barMax.value) * 100}%`;
const labelEvery = computed(() => Math.max(1, Math.ceil((report.value?.daily.length || 1) / 8)));

function pctText(c?: { pct: number | null }) {
  if (!c || c.pct === null || c.pct === undefined) return '';
  return `${c.pct > 0 ? '+' : ''}${c.pct}%`;
}
function pctClass(c: { delta: number } | undefined, invert = false) {
  if (!c || !c.delta) return '';
  return (c.delta > 0) !== invert ? 'up' : 'down';
}

function exportCsv() {
  const r = report.value;
  if (!r) return;
  const rows: any[][] = [
    [t('report.month'), r.month],
    [t('report.income'), r.totals.income],
    [t('report.expense'), r.totals.expense],
    [t('report.net'), r.totals.net],
    [t('report.opening'), r.balance.opening],
    [t('report.closing'), r.balance.closing],
    [],
    [t('report.expenseCat'), t('report.value'), '%'],
    ...r.categories.expense.map((c) => [c.name, c.value, c.pct]),
    [],
    [t('report.incomeCat'), t('report.value'), '%'],
    ...r.categories.income.map((c) => [c.name, c.value, c.pct]),
    [],
    [t('report.accountName'), t('report.prevBalance'), t('report.income'), t('report.expense'), t('report.net')],
    ...r.accounts.map((a) => [a.name, a.opening, a.income, a.expense, a.net]),
    [],
    [t('report.top'), t('c.date'), t('c.category'), t('c.amount')],
    ...r.topExpenses.map((x) => [x.note || x.category, x.date, x.category, x.amount])
  ];
  downloadText(toCSV([t('report.item'), t('report.value')], rows), `long-password-note-report-${r.month}.csv`);
  toast(`${t('c.export')} ✓`, 'info');
}

function printReport() { window.print(); }
</script>

<template>
  <Modal
    :open="open"
    :title="t('report.title')"
    width="wide"
    @close="emit('close')"
  >
    <template #sub>
      <div class="report-head-sub">
        <div class="btn-group">
          <button class="btn sm" :aria-label="t('report.prevMonth')" @click="shiftMonth(-1)"><Icon name="chevronLeft" /></button>
          <button class="btn sm month-label" :title="t('report.thisMonth')" @click="viewMonth = monthKey()">{{ monthLabel(viewMonth) }}</button>
          <button class="btn sm" :disabled="isCurrentMonth" :aria-label="t('report.nextMonth')" @click="shiftMonth(1)"><Icon name="chevronRight" /></button>
        </div>
        <span class="report-month-mobile">{{ monthLabel(viewMonth) }}</span>
        <span v-if="scopeLabel" class="report-scope">{{ scopeLabel }}</span>
      </div>
    </template>
    <div class="ledger-report">
      <!-- 移动端：月份切换改为页面两侧悬浮按钮 -->
      <div class="report-float-nav">
        <button class="report-float-btn prev" type="button" :aria-label="t('report.prevMonth')" @click="shiftMonth(-1)"><Icon name="chevronLeft" :size="18" /></button>
        <button class="report-float-btn next" type="button" :disabled="isCurrentMonth" :aria-label="t('report.nextMonth')" @click="shiftMonth(1)"><Icon name="chevronRight" :size="18" /></button>
      </div>
      <div v-if="loading" class="report-loading">
        <div class="skeleton" style="height:86px" />
        <div class="skeleton mt-16" style="height:160px" />
        <div class="skeleton mt-16" style="height:120px" />
      </div>

      <EmptyState v-else-if="failed" icon="alert" :title="t('c.error')" :hint="failed">
        <button class="btn sm" @click="load"><Icon name="refresh" :size="14" /> {{ t('c.retry') }}</button>
      </EmptyState>

      <EmptyState v-else-if="!hasData" icon="wallet" :title="t('report.empty')" :hint="t('report.emptyHint')" />

      <template v-else-if="report">
        <div class="report-kpis">
          <div class="rk">
            <span>{{ t('report.income') }}</span>
            <b class="pos">{{ money(report.totals.income) }}</b>
            <em v-if="pctText(report.compare.income)" :class="pctClass(report.compare.income)">{{ pctText(report.compare.income) }}</em>
            <em v-else class="dim">{{ t('report.noCompare') }}</em>
          </div>
          <div class="rk">
            <span>{{ t('report.expense') }}</span>
            <b class="neg">{{ money(report.totals.expense) }}</b>
            <em v-if="pctText(report.compare.expense)" :class="pctClass(report.compare.expense, true)">{{ pctText(report.compare.expense) }}</em>
            <em v-else class="dim">{{ t('report.noCompare') }}</em>
          </div>
          <div class="rk">
            <span>{{ t('report.net') }}</span>
            <b :class="report.totals.net < 0 ? 'neg' : 'pos'">{{ money(report.totals.net) }}</b>
            <em v-if="pctText(report.compare.net)" :class="pctClass(report.compare.net)">{{ pctText(report.compare.net) }}</em>
            <em v-else class="dim">{{ t('report.noCompare') }}</em>
          </div>
          <div class="rk">
            <span>{{ t('report.closing') }}</span>
            <b>{{ money(report.balance.closing) }}</b>
            <em class="dim">{{ t('report.opening') }} {{ money(report.balance.opening) }}</em>
          </div>
        </div>

        <div class="report-split mt-16">
          <div class="report-card">
            <h4 class="rs-title"><Icon name="pie" :size="14" /> {{ t('report.expenseCat') }}</h4>
            <Charts v-if="report.categories.expense.length" kind="donut" :data="report.categories.expense" />
            <EmptyState v-else icon="pie" :title="t('c.empty')" :hint="t('report.emptyHint')" />
          </div>
          <div class="report-card">
            <h4 class="rs-title"><Icon name="trendingUp" :size="14" /> {{ t('report.incomeCat') }}</h4>
            <Charts v-if="report.categories.income.length" kind="donut" :data="report.categories.income" />
            <EmptyState v-else icon="pie" :title="t('c.empty')" :hint="t('report.emptyHint')" />
          </div>
        </div>

        <section class="report-section">
          <h4 class="rs-title"><Icon name="activity" :size="14" /> {{ t('report.daily') }}</h4>
          <div class="rbars">
            <div v-for="(d, i) in report.daily" :key="d.date" class="rbar">
              <div class="rbar-cols">
                <i class="inc" :style="{ height: barHeight(d.income) }" :title="`${d.date} ${t('report.income')} ${money(d.income)}`" />
                <i class="exp" :style="{ height: barHeight(d.expense) }" :title="`${d.date} ${t('report.expense')} ${money(d.expense)}`" />
              </div>
              <span class="rbar-x">{{ i % labelEvery === 0 || i === report.daily.length - 1 ? Number(d.date.slice(8)) : '' }}</span>
            </div>
          </div>
          <div class="rbar-legend">
            <span><i class="inc" /> {{ t('report.income') }}</span>
            <span><i class="exp" /> {{ t('report.expense') }}</span>
            <span class="spacer" />
            <span class="dim">{{ t('report.maxDay') }} {{ report.extremes.maxExpenseDay ? `${report.extremes.maxExpenseDay.date.slice(5)} · ${money(report.extremes.maxExpenseDay.value)}` : '—' }}</span>
            <span class="dim">{{ t('report.avgDaily') }} {{ money(report.extremes.avgDailyExpense) }}</span>
            <span class="dim">{{ t('report.activeDays') }} {{ report.extremes.activeDays }}</span>
          </div>
        </section>

        <section v-if="report.accounts.length" class="report-section">
          <h4 class="rs-title"><Icon name="wallet" :size="14" /> {{ t('report.account') }}</h4>
          <div class="table-wrap report-accounts">
            <table class="table">
              <thead>
                <tr><th>{{ t('report.accountName') }}</th><th>{{ t('report.prevBalance') }}</th><th>{{ t('report.income') }}</th><th>{{ t('report.expense') }}</th><th>{{ t('report.net') }}</th></tr>
              </thead>
              <tbody>
                <tr v-for="a in report.accounts" :key="a.key">
                  <td><span class="racc"><Icon :name="a.icon" :size="13" /> {{ a.name }}<small v-if="a.ownerName" class="dim"> · {{ a.ownerName }}</small></span><b class="racc-net" :class="a.net < 0 ? 'neg' : 'pos'">{{ money(a.net) }}</b></td>
                  <td class="num" :data-label="t('report.prevBalance')" :class="a.opening < 0 ? 'neg' : ''">{{ money(a.opening) }}</td>
                  <td class="num pos" :data-label="t('report.income')">{{ money(a.income) }}</td>
                  <td class="num neg" :data-label="t('report.expense')">{{ money(a.expense) }}</td>
                  <td class="num" :data-label="t('report.net')" :class="a.net < 0 ? 'neg' : 'pos'">{{ money(a.net) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="report.topExpenses.length" class="report-section">
          <h4 class="rs-title"><Icon name="trendingDown" :size="14" /> {{ t('report.top') }}</h4>
          <ul class="rtop">
            <li v-for="(x, i) in report.topExpenses" :key="x.id">
              <span class="rtop-rank">{{ i + 1 }}</span>
              <span class="rtop-date">{{ x.date.slice(5) }}</span>
              <span class="rtop-cat">{{ x.category }}</span>
              <span class="rtop-note truncate">{{ x.note || '—' }}</span>
              <b>{{ money(x.amount) }}</b>
            </li>
          </ul>
        </section>
      </template>
    </div>

    <template #footer>
      <div class="modal-actions report-foot">
        <button class="btn sm" :disabled="!hasData" @click="exportCsv"><Icon name="download" :size="14" /> {{ t('report.export') }}</button>
        <button class="btn sm" :disabled="!hasData" @click="printReport"><Icon name="file" :size="14" /> {{ t('report.print') }}</button>
        <button class="btn sm primary" @click="emit('close')">{{ t('c.close') }}</button>
      </div>
    </template>
  </Modal>
</template>
