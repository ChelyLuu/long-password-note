<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import StatCard from '../../components/StatCard.vue';
import Charts from '../../components/Charts.vue';
import EmptyState from '../../components/EmptyState.vue';
import { api } from '../../api';
import { session, go, toast } from '../../state';
import { t } from '../../locales';
import { money, formatDate, relativeTime } from '../../utils/format';
import type { VaultItem, NoteItem, AuditItem, BookItem } from '../../types';

const stats = reactive({ vault: 0, ledger: 0, notes: 0, audits: 0 });
const vaults = ref<VaultItem[]>([]);
const notes = ref<NoteItem[]>([]);
const allNotes = ref<NoteItem[]>([]);
const activity = ref<AuditItem[]>([]);
const trend = ref<{ date: string; value: number }[]>([]);
const accountBalances = ref<{ name: string; amount: number; ownerId?: string; ownerName?: string }[]>([]);
const spent = ref(0);
const loading = ref(true);
// 首页统计只汇总「当前默认账簿」：避免个人账簿与共享账簿里的同名账户（如都叫「微信零钱」）
// 被合并成一行、余额混在一起。当前账簿与记账页共用 localStorage 的选择，可切换为共享账簿。
const books = ref<BookItem[]>([]);
const activeBookId = ref(localStorage.getItem('lpn.book') || '');
const activeBook = computed(() => books.value.find((b) => b.id === activeBookId.value) || null);

const greeting = () => t('home.title', { name: session.user?.displayName || '' });

// 小贴士按本地日期每天轮换：同一天内多次刷新保持一致，跨天自动切换
const TIP_KEYS = [
  'home.tipBody', 'home.tip2', 'home.tip3', 'home.tip4',
  'home.tip5', 'home.tip6', 'home.tip7', 'home.tip8',
  'home.tip9', 'home.tip10', 'home.tip11', 'home.tip12'
];
const dailyTip = computed(() => {
  const d = new Date();
  const dayIndex = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
  return t(TIP_KEYS[dayIndex % TIP_KEYS.length]);
});

// 近 7 日支出较前 7 日的变化（/api/ledger/summary 返回 14 天 trend）
const spendDelta = computed(() => {
  const a = trend.value;
  if (a.length < 14) return null;
  const sum = (xs: typeof a) => xs.reduce((s, x) => s + (Number(x.value) || 0), 0);
  const prev = sum(a.slice(0, 7));
  if (!prev) return null;
  const pct = Math.round(((sum(a.slice(7)) - prev) / prev) * 100);
  if (!pct) return null;
  return { text: `${pct > 0 ? '↑' : '↓'} ${Math.abs(pct)}%`, down: pct > 0 };
});
const weeklyNotes = computed(() => {
  const cutoff = Date.now() - 7 * 86400000;
  const n = allNotes.value.filter((x) => new Date(x.updatedAt).getTime() >= cutoff).length;
  return n > 0 ? `+${n}` : '';
});
// trend 固定返回 14 天，全为 0 时也应显示空态
const hasTrendData = computed(() => trend.value.some((x) => Number(x.value) > 0));
// 各账户累计结余：收入 − 支出，包含历史月份；环形图按结余绝对值计算占比
// 转账：转出账户 −金额，转入账户 +金额；账簿整体结余不受影响
const accountDonut = computed(() => accountBalances.value
  .map((row) => {
    const owner = row.ownerId && row.ownerId !== 'shared'
      ? (row.ownerId === session.user?.id ? t('ledger.myAccount') : (row.ownerName || ''))
      : '';
    return {
      name: owner ? `${owner} · ${row.name}` : (row.name || t('ledger.accountNone')),
      value: Math.abs(Number(row.amount) || 0),
      amount: Number(row.amount) || 0
    };
  })
  .filter((x) => x.value > 0)
  .sort((a, b) => b.value - a.value));
const hasAccountData = computed(() => accountDonut.value.length > 0);
const lastActivity = computed(() => {
  const time = activity.value[0]?.createdAt;
  return time ? t('home.lastActivity', { time: relativeTime(time) }) : t('c.empty');
});

async function load() {
  loading.value = true;
  try {
    // 先确定当前默认账簿：首页统计只汇总该账簿，不跨账簿合并
    try {
      books.value = await api<BookItem[]>('/api/books');
      if (!books.value.some((b) => b.id === activeBookId.value)) {
        activeBookId.value = books.value.find((b) => b.isDefault)?.id || books.value[0]?.id || '';
      }
      localStorage.setItem('lpn.book', activeBookId.value);
    } catch { /* 账簿加载失败时回退为不带 bookId 的全量统计 */ }
    const bookParam = activeBookId.value ? `?bookId=${encodeURIComponent(activeBookId.value)}` : '';
    const [profile, summary, v, n] = await Promise.all([
      api<any>('/api/profile'), api<any>(`/api/ledger/summary${bookParam}`),
      api<VaultItem[]>('/api/vault'), api<NoteItem[]>('/api/notes')
    ]);
    stats.vault = profile.stats.vault;
    stats.ledger = profile.stats.ledger;
    stats.notes = profile.stats.notes;
    stats.audits = profile.stats.audits;
    activity.value = profile.activity || [];
    spent.value = summary.expense;
    trend.value = summary.trend || [];
    accountBalances.value = summary.accountBalances || [];
    vaults.value = v.filter((x) => x.favorite).slice(0, 5);
    if (!vaults.value.length) vaults.value = v.slice(0, 5);
    allNotes.value = n;
    notes.value = n.slice(0, 4);
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ greeting() }}</h1>
        <p>{{ t('home.subtitle') }} · {{ formatDate(new Date().toISOString()) }}</p>
      </div>
    </div>

    <div class="grid g4 overview-stats">
      <StatCard icon="key" :label="t('home.vaultCount')" :value="stats.vault" :hint="t('vault.subtitle')" primary :loading="loading" clickable @click="go('user', 'vault')" />
      <StatCard icon="wallet" tone="red" :label="t('home.ledgerThisMonth')" :value="money(spent)" :hint="`${stats.ledger} ${t('ledger.recordCount')}`" :trend="spendDelta?.text" :trend-title="t('home.weekDelta')" :down="spendDelta?.down" :loading="loading" clickable @click="go('user', 'ledger')" />
      <StatCard icon="note" tone="green" :label="t('home.noteCount')" :value="stats.notes" :hint="t('notes.subtitle')" :trend="weeklyNotes" :trend-title="t('home.weekNotes')" :loading="loading" clickable @click="go('user', 'notes')" />
      <StatCard icon="activity" tone="blue" :label="t('home.auditCount')" :value="stats.audits" :hint="lastActivity" :loading="loading" clickable @click="go('user', 'profile')" />
    </div>

    <div class="card mt-16">
      <div class="card-head"><div><h3>{{ t('ledger.byAccount') }}</h3><p>{{ t('ledger.cumulative') }}<template v-if="activeBook"> · {{ t('books.book') }}：{{ activeBook.name }}</template></p></div><Icon name="pie" :size="17" class="dim" /></div>
      <div class="card-body">
        <div v-if="loading" class="skeleton" style="height:140px" />
        <EmptyState v-else-if="!hasAccountData" icon="pie" :title="t('c.empty')" :hint="t('ledger.emptyHint')" />
        <Charts v-else kind="donut" :data="accountDonut" />
      </div>
    </div>

    <div class="grid g-2-1 mt-16">
      <div class="card">
        <div class="card-head">
          <div><h3>{{ t('home.spendTrend') }}</h3><p>{{ t('ledger.dailyTrend') }}</p></div>
          <button class="btn sm ghost" @click="go('user', 'ledger')">{{ t('home.viewAll') }} <Icon name="arrowRight" :size="14" /></button>
        </div>
        <div class="card-body">
          <div v-if="loading" class="skeleton" style="height:180px" />
          <template v-else-if="hasTrendData">
            <Charts kind="line" :data="trend.map(x => ({ date: x.date, value: x.value }))" />
          </template>
          <EmptyState v-else icon="activity" :title="t('c.empty')" :hint="t('ledger.emptyHint')" />
        </div>
      </div>

      <div class="card">
        <div class="card-head"><div><h3>{{ t('c.quick') }}</h3><p>{{ t('top.quickAdd') }}</p></div></div>
        <div class="card-body">
          <div class="quick-grid">
            <button class="quick-btn" @click="go('user', 'vault')"><Icon name="key" /><span>{{ t('vault.add') }}</span></button>
            <button class="quick-btn" @click="go('user', 'ledger')"><Icon name="wallet" /><span>{{ t('ledger.add') }}</span></button>
            <button class="quick-btn" @click="go('user', 'notes')"><Icon name="note" /><span>{{ t('notes.add') }}</span></button>
            <button class="quick-btn" @click="go('user', 'friends')"><Icon name="userPlus" /><span>{{ t('fr.add') }}</span></button>
          </div>
          <div class="divider" />
          <div class="callout"><Icon name="info" /><div><b>{{ t('home.tip') }}：</b>{{ dailyTip }}</div></div>
        </div>
      </div>
    </div>

    <div class="grid g2 mt-16">
      <div class="card">
        <div class="card-head">
          <div><h3>{{ t('home.recentVault') }}</h3></div>
          <button class="btn sm ghost" @click="go('user', 'vault')">{{ t('home.viewAll') }}</button>
        </div>
        <div class="card-body" style="padding-top:6px;padding-bottom:6px">
          <div v-if="!vaults.length"><EmptyState icon="key" :title="t('vault.empty')" :hint="t('vault.emptyHint')" /></div>
          <div v-for="v in vaults" :key="v.id" class="list-row is-clickable" role="button" tabindex="0" @click="go('user', 'vault')" @keydown.enter.prevent="go('user', 'vault')">
            <div class="vault-logo" :style="{ background: v.favorite ? 'var(--accent)' : 'var(--surface-3)', color: v.favorite ? 'var(--on-accent)' : 'var(--text-2)' }">{{ v.title.slice(0, 1).toUpperCase() }}</div>
            <div class="lr-main"><div class="lr-title truncate">{{ v.title }}</div><div class="lr-sub truncate">{{ v.username }}</div></div>
            <span class="tag">{{ v.folder }}</span>
            <span class="row-arrow"><Icon name="arrowRight" :size="14" /></span>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div><h3>{{ t('home.recentNotes') }}</h3></div>
          <button class="btn sm ghost" @click="go('user', 'notes')">{{ t('home.viewAll') }}</button>
        </div>
        <div class="card-body" style="padding-top:6px;padding-bottom:6px">
          <div v-if="!notes.length"><EmptyState icon="note" :title="t('notes.empty')" :hint="t('notes.emptyHint')" /></div>
          <div v-for="n in notes" :key="n.id" class="list-row is-clickable" role="button" tabindex="0" @click="go('user', 'notes')" @keydown.enter.prevent="go('user', 'notes')">
            <div style="width:5px;height:32px;border-radius:4px;flex:none" :style="{ background: n.color }" />
            <div class="lr-main"><div class="lr-title truncate">{{ n.title }}</div><div class="lr-sub truncate">{{ n.body.replace(/[#*>`-]/g, '').slice(0, 60) || '—' }}</div></div>
            <span class="dim fs-12 nowrap">{{ relativeTime(n.updatedAt) }}</span>
            <span class="row-arrow"><Icon name="arrowRight" :size="14" /></span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
