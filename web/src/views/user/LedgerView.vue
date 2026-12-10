<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue';
import Icon from '../../components/Icon.vue';
import Modal from '../../components/Modal.vue';
import StatCard from '../../components/StatCard.vue';
import Charts from '../../components/Charts.vue';
import EmptyState from '../../components/EmptyState.vue';
import ShareDialog from '../../components/ShareDialog.vue';
import LedgerReportDialog from '../../components/LedgerReportDialog.vue';
import SelectMenu from '../../components/SelectMenu.vue';
import DatePicker from '../../components/DatePicker.vue';
import { api } from '../../api';
import { confirm, toast, session, consumeQuickCreate, pendingCreate } from '../../state';
import { t } from '../../locales';
import { money, toCSV, downloadText, monthKey, monthLabel, formatDate, localDateTime } from '../../utils/format';
import { evaluateAmountExpression } from '../../utils/calculator';
import { canWrite as canWriteLevel, isOwner as isOwnerLevel, canDeleteRecord, canEditRecord } from '../../utils/permission';
import type { LedgerItem, BookItem, BookAccount, BookCategory, SelectOption, LabelItem } from '../../types';

const BOOK_ICONS = ['book', 'wallet', 'briefcase', 'heart', 'home', 'users', 'coins', 'receipt'];
const BOOK_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444', '#14b8a6', '#64748b', '#84cc16'];

const month = ref(monthKey());
const reportOpen = ref(false);
const items = ref<LedgerItem[]>([]);
const summary = ref<any>({ income: 0, expense: 0, balance: 0, count: 0, byCategory: [], trend: [], categories: { expense: [], income: [] } });
// 顶部统计卡与「支出分类 / 每日支出」图表由同一个整体开关控制（默认开）
const showStats = computed(() => (session.user?.prefs?.ledgerCards as any) !== false);
const loading = ref(true);
const query = ref('');
const typeFilter = ref('');
const accountFilter = ref('');
const modal = ref(false);
const editing = ref<LedgerItem | null>(null);
const saving = ref(false);

const books = ref<BookItem[]>([]);
const activeBookId = ref(localStorage.getItem('lpn.book') || '');
const bookModal = ref(false);
const shareModal = ref(false);
const shareTab = ref<'members' | 'entities'>('members');
function openShare(tab: 'members' | 'entities') { shareTab.value = tab; shareModal.value = true; }
const bookSaving = ref(false);
const emptyBookForm = () => ({ id: '', name: '', icon: 'book', color: '#6366f1' });
const bookForm = reactive(emptyBookForm());

// 明细详情（只读）
const detail = ref<LedgerItem | null>(null);
const detailBookName = computed(() => books.value.find((b) => b.id === detail.value?.bookId)?.name || '—');
// 只有真正修改过才显示「修改人 / 修改时间」：新记录 updatedAt 与 createdAt 相同；
// 老版本没有 updatedBy，但可用时间戳差异判断是否改过（此时修改人显示占位符）。
const detailModified = computed(() => {
  const d = detail.value;
  if (!d) return false;
  return !!d.updatedBy || !!(d.updatedAt && d.createdAt && d.updatedAt !== d.createdAt);
});
function openDetail(item: LedgerItem) { detail.value = item; }
function ledgerTypeLabel(item: LedgerItem) {
  if (item.type === 'income') return t('c.income');
  if (item.type === 'transfer') return t('c.transfer');
  if (item.type === 'adjust') return t('c.adjust');
  return t('c.expense');
}
function ledgerMeta(item: LedgerItem) {
  if (item.type === 'transfer') return [accountDisplay(item.account, item.accountId), accountDisplay(item.toAccount || '', item.toAccountId)].filter(Boolean).join(' → ');
  return [item.category, accountDisplay(item.account, item.accountId)].filter(Boolean).join(' · ');
}
function ledgerTitle(item: LedgerItem) { return item.note || ledgerMeta(item); }
function ledgerSubtitle(item: LedgerItem) { return item.note ? ledgerMeta(item) : ''; }
function ledgerIcon(item: LedgerItem) {
  if (item.type === 'transfer') return 'arrowRight';
  if (item.type === 'adjust') return 'sliders';
  if (bookEntityMode.value && item.categoryId) {
    const c = [...categoryList('expense'), ...categoryList('income')].find((x) => x.id === item.categoryId);
    if (c?.icon) return c.icon;
  }
  return catIcon(item.category);
}
// 金额符号：转账不显示正负；校准按正负号展示，其余按收入/支出
function amountSign(item: LedgerItem) {
  if (item.type === 'transfer') return '';
  if (item.type === 'adjust') return item.amount >= 0 ? '+' : '−';
  return item.type === 'income' ? '+' : '−';
}

const activeBook = computed(() => books.value.find((b) => b.id === activeBookId.value) || null);
const canWrite = computed(() => canWriteLevel(activeBook.value?.permission));
const isOwner = computed(() => isOwnerLevel(activeBook.value?.permission));
const canDeleteItem = (i: LedgerItem) => canDeleteRecord(i, session.user?.id, activeBook.value?.permission);
const canEditItem = (i: LedgerItem) => canEditRecord(i, session.user?.id, activeBook.value?.permission);
const ownBooks = computed(() => books.value.filter((b) => !b.shared));
const sharedBooks = computed(() => books.value.filter((b) => b.shared));
// 删除中倒计时：每 30 秒刷新一次，避免整点才更新
const clockNow = ref(Date.now());
let clockTimer: number | undefined;
const deleteCountdown = (iso?: string | null) => {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - clockNow.value;
  if (!Number.isFinite(ms) || ms <= 0) return t('books.deleting');
  const mins = Math.floor(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const bookOptions = computed<SelectOption[]>(() => [
  ...ownBooks.value.map((b) => ({
    value: b.id, label: b.name, group: t('books.owner'), icon: b.icon, color: b.color,
    description: b.isDefault ? t('books.default') : undefined
  })),
  ...sharedBooks.value.map((b) => ({
    value: b.id, label: b.name, group: t('books.shared'), icon: b.icon, color: b.color,
    description: `${b.ownerName} · ${b.permission === 'edit' ? t('notes.canEdit') : t('notes.readOnly')}`
  }))
]);
// 共享账簿（我共享出去的 + 别人共享给我的）使用账簿级实体；个人未共享账簿沿用个人设置
const isSharedBook = computed(() => !!activeBook.value && (activeBook.value.shared || (activeBook.value.shareCount || 0) > 0));
const bookEntityMode = computed(() => isSharedBook.value && Array.isArray(activeBook.value?.accounts));
const bookAccounts = computed<BookAccount[]>(() => activeBook.value?.accounts || []);
const bookCategories = computed(() => activeBook.value?.categories || { expense: [], income: [] });
// 共享账簿中成员账户显示为「成员名 · 账户名」，共用账户不加前缀
const accountDisplay = (name: string, id?: string) => {
  if (!bookEntityMode.value) return name;
  const a = bookAccounts.value.find((x) => x.id === id) || bookAccounts.value.find((x) => x.name === name);
  if (!a || a.ownerId === 'shared') return a?.name || name;
  const who = a.ownerId === session.user?.id ? t('ledger.myAccount') : (a.ownerName || '');
  return who ? `${who} · ${a.name}` : a.name;
};
const accountGroup = (a: BookAccount) => a.ownerId === 'shared'
  ? t('ledger.sharedAccount')
  : a.ownerId === session.user?.id ? t('ledger.myAccount') : (a.ownerName || '');
const accountOptions = computed<SelectOption[]>(() => {
  if (bookEntityMode.value) {
    return bookAccounts.value.map((a) => ({ value: a.id, label: a.name, icon: a.icon || 'wallet', group: accountGroup(a) }));
  }
  const map = new Map<string, string>();
  (session.user?.prefs?.accounts || []).forEach((a: LabelItem) => map.set(a.value, a.icon || 'wallet'));
  items.value.forEach((i) => {
    if (i.account) map.set(i.account, map.get(i.account) || 'wallet');
    if (i.toAccount) map.set(i.toAccount, map.get(i.toAccount) || 'wallet');
  });
  if (!map.size) map.set('微信支付', 'wallet');
  return [...map.entries()].map(([v, ic]) => ({ value: v, label: v, icon: ic }));
});
const categoryList = (type: string): BookCategory[] => {
  if (!bookEntityMode.value || (type !== 'income' && type !== 'expense')) return [];
  return bookCategories.value[type] || [];
};
const categoryOptions = computed<SelectOption[]>(() => {
  if (bookEntityMode.value) return categoryList(form.type).map((c) => ({ value: c.id, label: c.name, icon: c.icon || 'receipt' }));
  return (session.user?.prefs?.categories?.[form.type] || []).map((c: LabelItem) => ({ value: c.value, label: c.value, icon: c.icon || 'receipt' }));
});
const adjustDirOptions = computed<SelectOption[]>(() => [
  { value: 'increase', label: t('ledger.adjustIncrease'), icon: 'trendingUp' },
  { value: 'decrease', label: t('ledger.adjustDecrease'), icon: 'trendingDown' }
]);
const hitAccountFilter = (i: LedgerItem, val: string) => {
  if (!val) return true;
  return bookEntityMode.value
    ? (i.accountId === val || i.toAccountId === val)
    : (i.account === val || i.toAccount === val);
};

const emptyForm = () => ({ type: 'expense' as 'income' | 'expense' | 'transfer' | 'adjust', adjustDir: 'increase' as 'increase' | 'decrease', amount: 0, categoryId: '', accountId: '', toAccountId: '', note: '', date: localDateTime() });
const form = reactive(emptyForm());

/**
 * 金额输入使用普通文本输入框而不是 number：
 * - number 输入框在中文输入法下会吞掉小数点（". " 被合成「。」），无法输入小数；
 * - 这里改用 text + inputmode="decimal"，并在输入时把全角句号/逗号归一成小数点，
 *   同时过滤掉非数字字符，等价于禁用中文输入。
 */
const amountText = ref('');
const amountComposing = ref(false);
function normalizeAmount(raw: string) {
  let s = raw.replace(/[。．，,]/g, '.').replace(/[^\d.]/g, '');
  const first = s.indexOf('.');
  if (first >= 0) s = s.slice(0, first + 1) + s.slice(first + 1).replace(/\./g, '');
  const [int, dec] = s.split('.');
  if (dec !== undefined && dec.length > 2) s = `${int}.${dec.slice(0, 2)}`;
  return s;
}
function onAmountInput(e: Event) {
  if (amountComposing.value) return;
  const el = e.target as HTMLInputElement;
  const next = normalizeAmount(el.value);
  amountText.value = next;
  if (el.value !== next) el.value = next;
  form.amount = next && !Number.isNaN(Number(next)) ? Number(next) : 0;
}
function onAmountCompositionStart() { amountComposing.value = true; }
function onAmountCompositionEnd(e: CompositionEvent) {
  amountComposing.value = false;
  onAmountInput(e);
}
// 输入法仍在合成时直接拦截按键，避免中文候选词进入金额框
function onAmountKeydown(e: KeyboardEvent) { if (e.isComposing) e.preventDefault(); }
function setAmount(n: number) { form.amount = n; amountText.value = n ? String(n) : ''; }

const calcOpen = ref(false);
const calcExpr = ref('');
const calcKeys = ['1', '2', '3', '+', '4', '5', '6', '-', '7', '8', '9', 'x', '0', '.', '%', '÷', '(', ')', '<-', '='];
const calcResult = computed<number | null>(() => {
  try {
    const value = Math.round(evaluateAmountExpression(calcExpr.value) * 100) / 100;
    return Object.is(value, -0) ? 0 : value;
  } catch { return null; }
});

const monthAccounts = computed(() => {
  if (bookEntityMode.value) {
    const ids = new Set<string>();
    for (const i of items.value) {
      if (i.accountId) ids.add(i.accountId);
      if (i.toAccountId) ids.add(i.toAccountId);
    }
    return [...ids].map((id) => bookAccounts.value.find((a) => a.id === id))
      .filter((a): a is BookAccount => !!a)
      .map((a) => ({ id: a.id, label: accountDisplay(a.name, a.id), icon: a.icon || 'wallet' }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }
  const set = new Set<string>();
  for (const i of items.value) {
    if (i.account) set.add(i.account);
    if (i.toAccount) set.add(i.toAccount);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .map((v) => ({ id: v, label: v, icon: accountOptions.value.find((o) => o.value === v)?.icon || 'wallet' }));
});
const accountFilterOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('ledger.accountAll'), icon: 'wallet' },
  ...monthAccounts.value.map((a) => ({ value: a.id, label: a.label, icon: a.icon }))
]);
const typeFilterOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('c.all'), icon: 'list' },
  { value: 'expense', label: t('c.expense'), icon: 'trendingDown' },
  { value: 'income', label: t('c.income'), icon: 'trendingUp' },
  { value: 'transfer', label: t('c.transfer'), icon: 'arrowRight' },
  { value: 'adjust', label: t('c.adjust'), icon: 'sliders' }
]);
const filtered = computed(() => items.value.filter((i) => (!typeFilter.value || i.type === typeFilter.value)
  && hitAccountFilter(i, accountFilter.value)
  && (!query.value.trim() || [i.note, i.category, i.account, i.toAccount].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()))));
const grouped = computed(() => {
  const map = new Map<string, LedgerItem[]>();
  for (const i of filtered.value) {
    const day = (i.date || '').slice(0, 10);
    if (!map.has(day)) map.set(day, []);
    map.get(day)!.push(i);
  }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
});
const dayTotal = (list: LedgerItem[]) => list.reduce((s, i) => {
  if (i.type === 'expense') return s - i.amount;
  if (i.type !== 'transfer') return s + i.amount;
  // 转账不改变账簿整体合计；按账户筛选时只看该账户的资金流入流出
  if (!accountFilter.value) return s;
  if (bookEntityMode.value) {
    if (i.accountId === accountFilter.value) return s - i.amount;
    if (i.toAccountId === accountFilter.value) return s + i.amount;
    return s;
  }
  if (i.account === accountFilter.value) return s - i.amount;
  if (i.toAccount === accountFilter.value) return s + i.amount;
  return s;
}, 0);
const topCategory = computed(() => summary.value.byCategory?.[0]?.name || '—');
const hasCategoryData = computed(() => (summary.value.byCategory || []).some((x: any) => Number(x.value) > 0));
const hasTrendData = computed(() => (summary.value.monthTrend || []).some((x: any) => Number(x.value) > 0));
const trendData = computed(() => (summary.value.monthTrend || []).map((x: any) => ({ date: x.date, value: Number(x.value) || 0 })));
// 月报沿用当前账簿与账户筛选，标题里展示筛选范围
const reportScopeLabel = computed(() => {
  const parts: string[] = [];
  if (activeBook.value?.name) parts.push(activeBook.value.name);
  const acc = accountFilterOptions.value.find((o) => o.value === accountFilter.value && o.value);
  if (acc) parts.push(acc.label);
  return parts.join(' · ');
});
const avgDaily = computed(() => {
  const days = new Set(items.value
    .filter((i) => i.type === 'expense' || (accountFilter.value && i.type === 'transfer' && hitAccountFilter(i, accountFilter.value)))
    .map((i) => (i.date || '').slice(0, 10))).size || 1;
  return summary.value.expense / days;
});
// 环比 helper：根据本月值 / 上月值 / 指标性质（正向=增加是好事，反向=减少是好事）
// 返回 { trend, down, title }，供 StatCard 直接消费
type TrendKind = 'positive' | 'negative'; // positive=增好事（收入/结余） negative=减好事（支出/日均支出）
function makeTrend(cur: number, prev: number, kind: TrendKind, unit: string = '%') {
  if (prev == null || prev === 0) {
    // 上月为 0：本月有值 → 显示「▲ 新增」；本月也是 0 → 不显示
    if (!cur) return null;
    const up = kind === 'positive';
    return { trend: up ? '▲ 新增' : '▲ 新增', down: !up, title: `上月为 0，本月 ${money(cur)}` };
  }
  const diff = cur - prev;
  const pct = (diff / Math.abs(prev)) * 100;
  const arrow = diff >= 0 ? '▲' : '▼';
  const sign = diff >= 0 ? '+' : '';
  let trend: string;
  if (unit === '%') {
    trend = `${arrow} ${sign}${pct.toFixed(1)}%`;
  } else {
    trend = `${arrow} ${sign}${money(diff)}`;
  }
  // 语义：正向指标 → 上升是好事（不带 down）；反向指标 → 下降是好事
  const good = (kind === 'positive' && diff >= 0) || (kind === 'negative' && diff <= 0);
  const verb = diff >= 0 ? '增加' : '减少';
  return { trend, down: !good, title: `较上月${verb} ${pct.toFixed(1)}%（上月 ${money(prev)}）` };
}
const trendIncome = computed(() => makeTrend(summary.value.income || 0, summary.value.prevIncome || 0, 'positive'));
const trendExpense = computed(() => makeTrend(summary.value.expense || 0, summary.value.prevExpense || 0, 'negative'));
const trendBalance = computed(() => makeTrend(summary.value.balance || 0, summary.value.prevBalance || 0, 'positive'));
const trendAvgDaily = computed(() => makeTrend(avgDaily.value, summary.value.prevAvgDailyExpense || 0, 'negative'));

async function loadBooks() {
  books.value = await api<BookItem[]>('/api/books');
  if (!books.value.some((b) => b.id === activeBookId.value)) {
    activeBookId.value = books.value.find((b) => b.isDefault)?.id || books.value[0]?.id || '';
  }
  localStorage.setItem('lpn.book', activeBookId.value);
}
function summaryUrl() {
  const account = accountFilter.value ? `&account=${encodeURIComponent(accountFilter.value)}` : '';
  return `/api/ledger/summary?month=${month.value}&bookId=${activeBookId.value}${account}`;
}
async function loadSummary() {
  try { summary.value = await api<any>(summaryUrl()); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function loadData() {
  loading.value = true;
  try {
    const [list, sum] = await Promise.all([
      api<LedgerItem[]>(`/api/ledger?month=${month.value}&bookId=${activeBookId.value}`),
      api<any>(summaryUrl())
    ]);
    items.value = list; summary.value = sum;
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
const booksReady = ref(false);
async function load() {
  try { await loadBooks(); } catch (e: any) { toast(e.message, 'error'); }
  // 账簿（含权限）加载完成前不能判定只读，否则快速新建会被误判
  booksReady.value = true;
  await loadData();
  flushQuickCreate();
}
/** 消费顶部栏登记的「快速新建记账」意图：必须等账簿权限就绪后再打开弹窗 */
function flushQuickCreate() {
  if (!booksReady.value) return;
  if (consumeQuickCreate('ledger')) openCreate();
}
function shiftMonth(n: number) {
  const [y, m] = month.value.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  month.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
const defaultAccountId = () => accountOptions.value[0]?.value || '';
const defaultCategoryId = (type: 'income' | 'expense') => {
  if (bookEntityMode.value) return categoryList(type)[0]?.id || '';
  return session.user?.prefs?.categories?.[type]?.[0]?.value || '其他';
};
function accountValue(name?: string, id?: string) {
  // 个人未共享账簿沿用名称模式（历史记录也可能带实体 id，不能直接用）
  if (!bookEntityMode.value) return name || '';
  if (id) return id;
  return bookAccounts.value.find((a) => a.name === name)?.id || '';
}
function openCreate() {
  if (!canWrite.value) { toast(t('books.readOnly'), 'error'); return; }
  editing.value = null;
  Object.assign(form, emptyForm());
  form.accountId = defaultAccountId();
  form.categoryId = defaultCategoryId('expense');
  amountText.value = ''; modal.value = true;
}
function openEdit(i: LedgerItem) {
  if (!canWrite.value) { toast(t('books.readOnly'), 'error'); return; }
  if (!canEditItem(i)) { toast(t('ledger.noEditShared'), 'error'); return; }
  editing.value = i;
  const allCats = [...categoryList('expense'), ...categoryList('income')];
  Object.assign(form, {
    type: i.type,
    adjustDir: i.type === 'adjust' && i.amount < 0 ? 'decrease' : 'increase',
    amount: i.type === 'adjust' ? Math.abs(i.amount) : i.amount,
    note: i.note || '',
    date: i.date,
    accountId: accountValue(i.account, i.accountId),
    toAccountId: accountValue(i.toAccount, i.toAccountId),
    categoryId: bookEntityMode.value ? (i.categoryId || allCats.find((c) => c.name === i.category)?.id || '') : i.category
  });
  if (bookEntityMode.value && (i.type === 'income' || i.type === 'expense') && !form.categoryId) {
    form.categoryId = defaultCategoryId(i.type);
  }
  amountText.value = form.amount ? String(form.amount) : ''; modal.value = true;
}
function switchType(type: 'income' | 'expense' | 'transfer' | 'adjust') {
  form.type = type;
  if (type === 'transfer') {
    form.categoryId = '';
    if (!form.toAccountId || form.toAccountId === form.accountId) {
      form.toAccountId = accountOptions.value.find((o) => o.value !== form.accountId)?.value || '';
    }
    return;
  }
  if (type === 'adjust') { form.categoryId = ''; return; }
  if (!categoryOptions.value.some((o) => o.value === form.categoryId)) form.categoryId = defaultCategoryId(type);
}
function toggleCalc() {
  if (calcOpen.value) { calcOpen.value = false; return; }
  calcExpr.value = form.amount ? String(form.amount) : '';
  calcOpen.value = true;
}
function calcPress(key: string) {
  if (key === '<-') { calcExpr.value = calcExpr.value.slice(0, -1); return; }
  if (key === '=') { applyCalc(); return; }
  const map: Record<string, string> = { x: '*', '×': '*', '÷': '/', '−': '-' };
  calcExpr.value += map[key] || key;
}
function applyCalc() {
  if (calcResult.value === null) { toast(t('ledger.calcInvalid'), 'error'); return; }
  setAmount(calcResult.value);
  calcOpen.value = false;
}
async function save() {
  if (!form.amount || form.amount <= 0) { toast(t('c.required'), 'error'); return; }
  if (!form.accountId) { toast(t('c.required'), 'error'); return; }
  if (form.type === 'transfer' && (!form.toAccountId || form.toAccountId === form.accountId)) { toast(t('ledger.transferInvalid'), 'error'); return; }
  if (!canWrite.value) { toast(t('books.readOnly'), 'error'); return; }
  saving.value = true;
  try {
    const accName = (id: string) => bookEntityMode.value
      ? (bookAccounts.value.find((a) => a.id === id)?.name || '')
      : id;
    const catName = (id: string) => {
      if (!bookEntityMode.value) return id;
      return [...categoryList('expense'), ...categoryList('income')].find((c) => c.id === id)?.name || '其他';
    };
    const isNormal = form.type === 'income' || form.type === 'expense';
    const payload = {
      ...form,
      bookId: activeBookId.value,
      account: accName(form.accountId),
      toAccount: form.type === 'transfer' ? accName(form.toAccountId) : '',
      category: isNormal ? catName(form.categoryId) : form.type === 'transfer' ? '转账' : '余额校准',
      // 校准记录按方向转成带符号差额，其余类型原样提交
      amount: form.type === 'adjust' && form.adjustDir === 'decrease' ? -form.amount : form.amount
    };
    if (editing.value) await api(`/api/ledger/${editing.value.id}`, { method: 'PUT', body: payload });
    else await api('/api/ledger', { method: 'POST', body: payload });
    modal.value = false; toast(editing.value ? t('c.updated') : t('c.created'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  saving.value = false;
}
async function remove(i: LedgerItem) {
  if (!canWrite.value) { toast(t('books.readOnly'), 'error'); return; }
  if (!canDeleteItem(i)) { toast(t('ledger.noDeleteShared'), 'error'); return; }
  if (!await confirm(t('c.delete'), t('ledger.deleteConfirm'), true, t('c.delete'))) return;
  try { await api(`/api/ledger/${i.id}`, { method: 'DELETE' }); toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}

function openBookManager() { Object.assign(bookForm, emptyBookForm()); bookModal.value = true; }
const ownBook = (id: string) => books.value.find((b) => b.id === id && !b.shared);
function editBook(b: BookItem) {
  if (!ownBook(b.id) || b.deletingAt) return;
  Object.assign(bookForm, { id: b.id, name: b.name, icon: b.icon, color: b.color });
}
async function saveBook() {
  if (!bookForm.name.trim()) { toast(t('c.required'), 'error'); return; }
  if (bookForm.id && (!ownBook(bookForm.id) || books.value.find((b) => b.id === bookForm.id)?.deletingAt)) {
    toast(t('books.deleting'), 'error'); return;
  }
  bookSaving.value = true;
  try {
    const body = { name: bookForm.name.trim(), icon: bookForm.icon, color: bookForm.color };
    if (bookForm.id) await api(`/api/books/${bookForm.id}`, { method: 'PUT', body });
    else {
      const created = await api<BookItem>('/api/books', { method: 'POST', body });
      activeBookId.value = created.id;
    }
    toast(bookForm.id ? t('c.updated') : t('c.created'));
    Object.assign(bookForm, emptyBookForm());
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  bookSaving.value = false;
}
async function removeBook(b: BookItem) {
  if (!ownBook(b.id)) return;
  if (b.deletingAt) { toast(t('books.deleting'), 'error'); return; }
  const shared = (b.shareCount || 0) > 0;
  if (!await confirm(t('c.delete') + ' · ' + b.name, t(shared ? 'books.deleteSharedConfirm' : 'books.deleteConfirm'), true, t('c.delete'))) return;
  try {
    const res = await api<{ ok: boolean; pending: boolean; deleteAt?: string; deletedRecords?: number }>(`/api/books/${b.id}`, { method: 'DELETE' });
    if (res.pending) {
      toast(t('books.deleteScheduled', { time: formatDate(res.deleteAt || '', true) }), 'info');
    } else {
      if (activeBookId.value === b.id) activeBookId.value = '';
      if (bookForm.id === b.id) Object.assign(bookForm, emptyBookForm());
      toast(t('c.deleted'));
    }
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function restoreBook(b: BookItem) {
  if (!ownBook(b.id) || !b.deletingAt) return;
  if (!await confirm(t('books.restore') + ' · ' + b.name, t('books.restoreConfirm'), true, t('books.restore'))) return;
  try {
    await api(`/api/books/${b.id}/restore`, { method: 'POST' });
    toast(t('books.deleteCanceledToast'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function backupBook(b: BookItem) {
  try {
    const data = await api<{ book: BookItem; exportedAt: string; records: LedgerItem[] }>(`/api/books/${b.id}/backup`);
    const rows = data.records.map((i) => [i.date, ledgerTypeLabel(i), i.amount, i.category, accountDisplay(i.account, i.accountId), i.toAccount ? accountDisplay(i.toAccount, i.toAccountId) : '', i.note, i.creatorName || i.creatorUsername || '']);
    const csv = toCSV(
      [t('c.date'), t('c.type'), t('c.amount'), t('c.category'), t('c.account'), t('ledger.toAccount'), t('ledger.note'), t('ledger.creator')],
      rows
    );
    downloadText(`\uFEFF${csv}`, `long-password-note-book-${b.name}-${data.exportedAt.slice(0, 10)}.csv`);
    toast(t('books.backupDone'));
  } catch (e: any) { toast(e.message, 'error'); }
}
async function setDefaultBook(b: BookItem) {
  if (!ownBook(b.id) || b.deletingAt) return;
  try {
    await api(`/api/books/${b.id}`, { method: 'PUT', body: { name: b.name, icon: b.icon, color: b.color, isDefault: true } });
    toast(t('c.updated')); await loadBooks();
  } catch (e: any) { toast(e.message, 'error'); }
}
const categoryIcon = (c: string) => ({ '餐饮': 'coffee', '购物': 'cart', '交通': 'car', '居住': 'home', '娱乐': 'film', '医疗': 'heart', '订阅': 'refresh', '通讯': 'smartphone', '贷款': 'loan', '花呗': 'huabei', '利息': 'interest', '工资': 'briefcase', '兼职': 'laptop', '理财': 'trendingUp' } as Record<string, string>)[c] || 'receipt';
const categoryIconMap = computed<Record<string, string>>(() => {
  const m: Record<string, string> = {};
  const cats = session.user?.prefs?.categories;
  if (cats) { [...(cats.expense || []), ...(cats.income || [])].forEach((c) => { if (c.value) m[c.value] = c.icon || 'receipt'; }); }
  return m;
});
function catIcon(name: string) { return categoryIconMap.value[name] || categoryIcon(name); }
watch(month, () => { accountFilter.value = ''; loadData(); });
watch(activeBookId, (v) => { localStorage.setItem('lpn.book', v); accountFilter.value = ''; loadData(); });
watch(accountFilter, loadSummary);
watch(modal, (v) => { if (!v) calcOpen.value = false; });
// 同页内的快速新建：路由不变、组件不会重建，靠监听待执行意图即时消费
watch(pendingCreate, (v) => { if (v === 'ledger') flushQuickCreate(); });
onMounted(() => {
  load();
  clockTimer = window.setInterval(() => { clockNow.value = Date.now(); }, 30_000);
});
onUnmounted(() => {
  if (clockTimer) window.clearInterval(clockTimer);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('ledger.title') }}</h1><p>{{ t('ledger.subtitle') }}</p></div>
      <div class="page-actions">
        <button class="btn manage-books-btn" @click="openBookManager"><Icon name="book" /> {{ t('books.manage') }}</button>
        <button class="btn" @click="reportOpen = true"><Icon name="barChart" /> {{ t('ledger.report') }}</button>
        <button class="btn primary" :disabled="!canWrite" @click="openCreate"><Icon name="plus" /> {{ t('ledger.add') }}</button>
      </div>
    </div>

    <div class="book-bar">
      <div class="book-current" :style="{ '--book-color': activeBook?.color || '#6366f1' }">
        <Icon :name="activeBook?.icon || 'book'" :size="19" />
        <div class="bc-text">
          <b>{{ activeBook?.name || t('books.empty') }}</b>
          <span>{{ t('books.book') }} · {{ t('books.records', { n: activeBook?.recordCount ?? 0 }) }}<template v-if="activeBook?.isDefault"> · {{ t('books.default') }}</template></span>
        </div>
        <button class="icon-btn book-gear" type="button" :title="t('books.manage')" :aria-label="t('books.manage')" @click="openBookManager"><Icon name="gear" :size="15" /></button>
      </div>
      <SelectMenu v-model="activeBookId" class="book-picker" :options="bookOptions" icon="book" :aria-label="t('books.book')" />
      <button class="btn sm book-share-btn" :disabled="!isOwner" :title="t('books.share')" @click="openShare('members')"><Icon name="share" /><span class="btn-label">{{ t('books.share') }}</span></button>
      <button v-if="isSharedBook" class="btn sm" :title="t('ledger.manageEntities')" @click="openShare('entities')"><Icon name="sliders" /><span class="btn-label">{{ t('ledger.manageEntities') }}</span></button>
      <span v-if="activeBook?.shared" class="badge" :class="activeBook.permission === 'edit' ? 'accent' : 'info'">
        {{ activeBook.permission === 'edit' ? t('notes.canEdit') : t('notes.readOnly') }} · {{ activeBook.ownerName }}
      </span>
      <span v-if="activeBook?.deletingAt" class="badge warning" :title="t('books.deleteCountdown', { time: formatDate(activeBook.deletingAt, true) })">
        {{ t('books.deleting') }} · {{ deleteCountdown(activeBook.deletingAt) }}
      </span>
      <span class="spacer" />
      <span class="fs-12 dim">{{ t('books.createHint') }}</span>
    </div>

    <div class="toolbar ledger-toolbar">
      <div class="ledger-tools-row ledger-tools-filters">
        <div class="btn-group">
          <button class="btn sm" @click="shiftMonth(-1)"><Icon name="chevronLeft" /></button>
          <button class="btn sm month-label" @click="month = monthKey()">{{ monthLabel(month) }}</button>
          <button class="btn sm" @click="shiftMonth(1)"><Icon name="chevronRight" /></button>
        </div>
        <SelectMenu v-model="typeFilter" class="type-filter" :options="typeFilterOptions" size="sm" :aria-label="t('c.type')" />
        <SelectMenu v-model="accountFilter" class="account-filter" :options="accountFilterOptions" size="sm" :aria-label="t('ledger.accountFilter')" />
      </div>
      <div class="ledger-tools-row ledger-tools-search">
        <span class="spacer" />
        <div class="input-icon"><Icon name="search" /><input v-model="query" class="input" :placeholder="t('c.search')" /></div>
        <button class="btn sm" @click="load"><Icon name="refresh" /></button>
      </div>
    </div>

    <div v-if="showStats" class="grid g4 overview-stats">
      <StatCard icon="trendingUp" tone="green" :label="t('ledger.totalIncome')" :value="money(summary.income)" :loading="loading"
        :trend="trendIncome?.trend" :down="trendIncome?.down" :trend-title="trendIncome?.title" />
      <StatCard icon="trendingDown" tone="red" :label="t('ledger.totalExpense')" :value="money(summary.expense)" :loading="loading"
        :trend="trendExpense?.trend" :down="trendExpense?.down" :trend-title="trendExpense?.title" />
      <StatCard icon="wallet" :label="t('c.balance')" :value="money(summary.balance)" :hint="`${summary.count} ${t('ledger.recordCount')}`" primary :loading="loading"
        :trend="trendBalance?.trend" :down="trendBalance?.down" :trend-title="trendBalance?.title" />
      <StatCard icon="pie" tone="amber" :label="t('ledger.avgDaily')" :value="money(avgDaily)" :hint="`${t('ledger.topCategory')}: ${topCategory}`" :loading="loading"
        :trend="trendAvgDaily?.trend" :down="trendAvgDaily?.down" :trend-title="trendAvgDaily?.title" />
    </div>


    <div v-if="showStats" class="grid g-1-2 mt-16">
      <div class="card">
        <div class="card-head"><div><h3>{{ t('ledger.byCategory') }}</h3><p>{{ monthLabel(month) }}</p></div><Icon name="pie" :size="17" class="dim" /></div>
        <div class="card-body">
          <div v-if="loading" class="skeleton" style="height:140px" />
          <EmptyState v-else-if="!hasCategoryData" icon="pie" :title="t('c.empty')" :hint="t('ledger.emptyHint')" />
          <Charts v-else kind="donut" :data="summary.byCategory || []" />
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h3>{{ t('ledger.dailyTrend') }}</h3><p>{{ t('c.trend') }}</p></div></div>
        <div class="card-body">
          <div v-if="loading" class="skeleton" style="height:180px" />
          <template v-else-if="hasTrendData">
            <Charts kind="line" :data="trendData" :show-values="true" show-average :average-label="t('ledger.avgDaily')" />
          </template>
          <EmptyState v-else icon="activity" :title="t('c.empty')" :hint="t('ledger.emptyHint')" />
        </div>
      </div>
    </div>

    <div class="section-title">{{ t('ledger.groupByDate') }} <span class="dim fs-12">{{ filtered.length }} {{ t('ledger.recordCount') }}</span></div>
    <div class="card">
      <div v-if="loading" class="card-body"><div v-for="i in 5" :key="i" class="skeleton" style="height:44px;margin-bottom:10px" /></div>
      <EmptyState v-else-if="!grouped.length" icon="wallet" :title="query || typeFilter ? t('c.empty') : t('ledger.empty')" :hint="query || typeFilter ? t('c.emptyHint') : t('ledger.emptyHint')">
        <button v-if="canWrite" class="btn primary" @click="openCreate"><Icon name="plus" /> {{ t('ledger.add') }}</button>
      </EmptyState>
      <div v-else class="card-body" style="padding-top:6px">
        <div v-for="[date, list] in grouped" :key="date" class="ledger-day">
          <div class="ledger-day-head"><span>{{ formatDate(date) }} · {{ t('ledger.groupByDate') }}</span><span>{{ money(dayTotal(list)) }}</span></div>
          <div class="card" style="box-shadow:none;overflow:hidden">
            <div v-for="i in list" :key="i.id" class="ledger-row" @click="openDetail(i)">
              <div class="ledger-icon" :class="{ income: i.type === 'income', transfer: i.type === 'transfer' }"><Icon :name="ledgerIcon(i)" /></div>
              <div class="ledger-main"><b>{{ ledgerTitle(i) }}</b><span v-if="ledgerSubtitle(i)">{{ ledgerSubtitle(i) }}</span></div>
              <div class="ledger-amount" :class="{ income: i.type === 'income', transfer: i.type === 'transfer' }">{{ amountSign(i) }}{{ money(Math.abs(i.amount)) }}</div>
              <template v-if="canWrite">
                <button v-if="canEditItem(i)" class="icon-btn sm" @click.stop="openEdit(i)"><Icon name="pencil" :size="15" /></button>
                <button v-if="canDeleteItem(i)" class="icon-btn sm" style="color:var(--red)" @click.stop="remove(i)"><Icon name="trash" :size="15" /></button>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>

    <Modal :open="modal" :title="editing ? t('ledger.editRecord') : t('ledger.newRecord')" @close="modal = false">
      <div class="segmented" style="width:100%;margin-bottom:18px">
        <button style="flex:1;justify-content:center" :class="{ active: form.type === 'expense' }" @click="switchType('expense')"><Icon name="trendingDown" /> {{ t('c.expense') }}</button>
        <button style="flex:1;justify-content:center" :class="{ active: form.type === 'income' }" @click="switchType('income')"><Icon name="trendingUp" /> {{ t('c.income') }}</button>
        <button style="flex:1;justify-content:center" :class="{ active: form.type === 'transfer' }" @click="switchType('transfer')"><Icon name="arrowRight" /> {{ t('c.transfer') }}</button>
        <button style="flex:1;justify-content:center" :class="{ active: form.type === 'adjust' }" @click="switchType('adjust')"><Icon name="sliders" /> {{ t('c.adjust') }}</button>
      </div>
      <div class="form-grid">
        <div class="field full">
          <label class="field-label">{{ t('c.amount') }}<span class="req">*</span></label>
          <div class="input-icon amount-input">
            <input
              :value="amountText"
              class="input"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              lang="en"
              placeholder="0.00"
              style="font-size:20px;font-weight:700;ime-mode:disabled"
              @input="onAmountInput"
              @compositionstart="onAmountCompositionStart"
              @compositionend="onAmountCompositionEnd"
              @keydown="onAmountKeydown"
            />
            <button type="button" class="icon-btn input-suffix" :class="{ active: calcOpen }" :title="t('ledger.calc')" :aria-label="t('ledger.calc')" @click="toggleCalc"><Icon name="calculator" :size="16" /></button>
            <div v-if="calcOpen" class="popover calc-popover" @click.stop>
              <div class="calc-input-wrap">
                <input v-model="calcExpr" class="calc-expr" type="text" autocomplete="off" spellcheck="false" :placeholder="t('ledger.calcPlaceholder')" @keydown.enter.prevent="applyCalc" @keydown.esc.stop="calcOpen = false" />
                <button type="button" class="calc-clear" :title="t('ledger.calcClear')" :aria-label="t('ledger.calcClear')" @click="calcExpr = ''">×</button>
              </div>
              <div class="calc-result" :class="{ error: calcResult === null }">{{ calcResult === null ? t('ledger.calcInvalid') : calcResult }}</div>
              <div class="calc-grid">
                <button v-for="k in calcKeys" :key="k" type="button" class="calc-key" :class="{ op: '+-*/%x×÷−'.includes(k), equals: k === '=' }" @click="calcPress(k)">{{ k }}</button>
              </div>
            </div>
          </div>
        </div>
        <div v-if="form.type !== 'transfer' && form.type !== 'adjust'" class="field"><label class="field-label">{{ t('c.category') }}</label><SelectMenu v-model="form.categoryId" :options="categoryOptions" :aria-label="t('c.category')" /></div>
        <div v-if="form.type === 'adjust'" class="field"><label class="field-label">{{ t('ledger.adjustDir') }}</label>
          <SelectMenu v-model="form.adjustDir" :options="adjustDirOptions" :aria-label="t('ledger.adjustDir')" />
        </div>
        <div class="field"><label class="field-label">{{ form.type === 'transfer' ? t('ledger.fromAccount') : t('c.account') }}</label><SelectMenu v-model="form.accountId" :options="accountOptions" :aria-label="form.type === 'transfer' ? t('ledger.fromAccount') : t('c.account')" /></div>
        <div v-if="form.type === 'transfer'" class="field"><label class="field-label">{{ t('ledger.toAccount') }}</label><SelectMenu v-model="form.toAccountId" :options="accountOptions" :aria-label="t('ledger.toAccount')" /></div>
        <div class="field full"><label class="field-label">{{ t('c.date') }}</label><DatePicker v-model="form.date" with-time :placeholder="t('c.date')" /></div>
        <div class="field full"><label class="field-label">{{ t('ledger.note') }}</label><input v-model="form.note" class="input" :placeholder="t('ledger.note')" /></div>
      </div>
      <template #footer>
        <div class="modal-actions">
          <button class="btn" @click="modal = false">{{ t('c.cancel') }}</button>
          <button class="btn primary" :disabled="saving" @click="save"><Icon name="save" /> {{ t('c.save') }}</button>
        </div>
      </template>
    </Modal>

    <Modal :open="!!detail" :title="t('ledger.detail')" @close="detail = null">
      <div v-if="detail">
        <div class="row mb-16" style="gap:11px">
          <div class="ledger-icon" :class="{ income: detail.type === 'income', transfer: detail.type === 'transfer' }"><Icon :name="ledgerIcon(detail)" /></div>
          <div class="ledger-main"><b>{{ ledgerTitle(detail) }}</b><span v-if="ledgerSubtitle(detail)">{{ ledgerSubtitle(detail) }}</span></div>
          <div class="ledger-amount" :class="{ income: detail.type === 'income', transfer: detail.type === 'transfer' }" style="font-size:17px;white-space:nowrap;margin-left:auto">{{ amountSign(detail) }}{{ money(Math.abs(detail.amount)) }}</div>
        </div>
        <div class="kv"><span>{{ t('c.type') }}</span><b>{{ ledgerTypeLabel(detail) }}</b></div>
        <template v-if="detail.type === 'transfer'">
          <div class="kv"><span>{{ t('ledger.fromAccount') }}</span><b>{{ accountDisplay(detail.account, detail.accountId) }}</b></div>
          <div class="kv"><span>{{ t('ledger.toAccount') }}</span><b>{{ detail.toAccount ? accountDisplay(detail.toAccount, detail.toAccountId) : '—' }}</b></div>
        </template>
        <div class="kv"><span>{{ t('c.date') }}</span><b class="mono">{{ formatDate(detail.date, true) }}</b></div>
        <div class="kv"><span>{{ t('ledger.note') }}</span><b>{{ detail.note || '—' }}</b></div>
        <div class="kv"><span>{{ t('books.name') }}</span><b>{{ detailBookName }}</b></div>
        <div class="kv"><span>{{ t('ledger.creator') }}</span><b>{{ detail.creatorName || detail.creatorUsername || '—' }}</b></div>
        <div class="kv"><span>{{ t('c.createdAt') }}</span><b class="mono">{{ formatDate(detail.createdAt, true) }}</b></div>
        <template v-if="detailModified">
          <div class="kv"><span>{{ t('ledger.editor') }}</span><b>{{ detail.updaterName || detail.updaterUsername || '—' }}</b></div>
          <div class="kv"><span>{{ t('c.updatedAt') }}</span><b class="mono">{{ formatDate(detail.updatedAt || '', true) }}</b></div>
        </template>
      </div>
      <template #footer>
        <button class="btn" @click="detail = null">{{ t('c.close') }}</button>
      </template>
    </Modal>

    <LedgerReportDialog :open="reportOpen" :month="month" :book-id="activeBookId" :account="accountFilter" :scope-label="reportScopeLabel" @close="reportOpen = false" />

    <Modal :open="bookModal" width="normal" :title="t('books.manage')" :subtitle="t('books.createHint')" @close="bookModal = false">
      <div class="form-grid">
        <div class="field"><label class="field-label">{{ t('books.name') }}<span class="req">*</span></label><input v-model="bookForm.name" class="input" :placeholder="t('books.name')" /></div>
        <div class="field full"><label class="field-label">{{ t('books.icon') }}</label>
          <div class="row wrap" style="gap:6px">
            <button v-for="ic in BOOK_ICONS" :key="ic" class="book-icon-btn" :class="{ active: bookForm.icon === ic }" @click="bookForm.icon = ic"><Icon :name="ic" :size="16" /></button>
          </div>
        </div>
        <div class="field full"><label class="field-label">{{ t('c.color') }}</label>
          <div class="row" style="gap:8px">
            <button v-for="c in BOOK_COLORS" :key="c" class="color-dot" :class="{ active: bookForm.color === c }" :style="{ background: c }" @click="bookForm.color = c" />
          </div>
        </div>
        <div class="field full">
          <div :class="bookForm.id ? 'book-form-actions' : 'book-form-create'">
            <button class="btn primary" :disabled="bookSaving" @click="saveBook"><Icon name="save" /> {{ bookForm.id ? t('c.save') : t('books.newBook') }}</button>
            <button v-if="bookForm.id" class="btn" @click="Object.assign(bookForm, emptyBookForm())">{{ t('c.cancel') }}</button>
          </div>
        </div>
      </div>
      <div class="section-title" style="margin:20px 0 6px">{{ t('books.owner') }} <span class="dim fs-12">{{ ownBooks.length }}</span></div>
      <div v-for="b in ownBooks" :key="b.id" class="share-row">
        <div class="sr-icon" :style="{ background: b.color }"><Icon :name="b.icon" :size="16" /></div>
        <div class="sr-main"><b>{{ b.name }}
          <span v-if="b.isDefault" class="tag accent">{{ t('books.default') }}</span>
          <span v-if="b.deletingAt" class="tag warning" :title="t('books.deleteCountdown', { time: formatDate(b.deletingAt, true) })">{{ t('books.deleting') }} · {{ deleteCountdown(b.deletingAt) }}</span>
        </b>
          <span>{{ t('books.records', { n: b.recordCount }) }} · {{ t('share.list') }} {{ b.shareCount }}</span></div>
        <button class="btn sm" :title="t('books.backup')" @click="backupBook(b)"><Icon name="download" :size="14" /> {{ t('books.backup') }}</button>
        <template v-if="b.deletingAt">
          <button class="btn sm primary" @click="restoreBook(b)"><Icon name="rotate" :size="14" /> {{ t('books.restore') }}</button>
        </template>
        <template v-else>
          <button class="btn sm" :disabled="b.isDefault" @click="setDefaultBook(b)">{{ t('books.setDefault') }}</button>
          <button class="icon-btn sm" :title="t('books.rename')" @click="editBook(b)"><Icon name="pencil" :size="15" /></button>
          <button class="icon-btn sm" style="color:var(--red)" :title="t('c.delete')" @click="removeBook(b)"><Icon name="trash" :size="15" /></button>
        </template>
      </div>
      <div class="section-title" style="margin:16px 0 6px">{{ t('books.shared') }} <span class="dim fs-12">{{ sharedBooks.length }}</span></div>
      <div v-for="b in sharedBooks" :key="b.id" class="share-row">
        <div class="sr-icon" :style="{ background: b.color }"><Icon :name="b.icon" :size="16" /></div>
        <div class="sr-main"><b>{{ b.name }}
          <span v-if="b.deletingAt" class="tag warning" :title="t('books.deleteCountdown', { time: formatDate(b.deletingAt, true) })">{{ t('books.deleting') }} · {{ deleteCountdown(b.deletingAt) }}</span>
        </b>
          <span>{{ b.ownerName }} · {{ t('books.records', { n: b.recordCount }) }}</span></div>
        <button class="btn sm" :title="t('books.backup')" @click="backupBook(b)"><Icon name="download" :size="14" /> {{ t('books.backup') }}</button>
      </div>
      <template #footer><button class="btn" @click="bookModal = false">{{ t('c.close') }}</button></template>
    </Modal>

    <ShareDialog :open="shareModal" resource-type="book" :resource-id="activeBookId" :resource-name="activeBook?.name || ''"
      :can-manage="isOwner" :owner-name="activeBook?.ownerName" :permission="activeBook?.permission" :initial-tab="shareTab"
      @close="shareModal = false" @changed="loadBooks" />
  </div>
</template>
