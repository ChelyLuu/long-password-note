<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import EmptyState from '../../components/EmptyState.vue';
import { api } from '../../api';
import { confirm, toast, go, refreshNotifications } from '../../state';
import { t } from '../../locales';
import { formatDate, relativeTime } from '../../utils/format';
import { notificationText, notificationIcon, notificationTone } from '../../utils/notification';
import type { NotificationItem, NotificationsPayload } from '../../types';

const items = ref<NotificationItem[]>([]);
const unread = ref(0);
const total = ref(0);
const filtered = ref(0);
const tab = ref<'all' | 'unread'>('all');
const loading = ref(true);
const loadingMore = ref(false);
const LIMIT = 30;

async function load(reset = true) {
  if (reset) loading.value = true;
  else loadingMore.value = true;
  try {
    const q = new URLSearchParams({ limit: String(LIMIT), offset: reset ? '0' : String(items.value.length) });
    if (tab.value === 'unread') q.set('unread', '1');
    const data = await api<NotificationsPayload>(`/api/notifications?${q}`);
    items.value = reset ? data.items : [...items.value, ...data.items];
    unread.value = data.unread;
    if (typeof data.filtered === 'number') {
      // total 是不受筛选影响的全部数量，filtered 只用于当前标签的分页
      total.value = data.total;
      filtered.value = data.filtered;
    } else {
      // 兼容旧服务端：其 total 是筛选后数量，不能拿来覆盖「全部」计数
      filtered.value = data.total;
      if (tab.value === 'all') total.value = data.total;
    }
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
  loadingMore.value = false;
  refreshNotifications();
}
onMounted(() => load());

function switchTab(v: 'all' | 'unread') {
  if (tab.value === v) return;
  tab.value = v;
  load();
}
const hasMore = computed(() => items.value.length < filtered.value);

async function markRead(n: NotificationItem) {
  if (n.readAt) return;
  try {
    await api('/api/notifications/read', { method: 'POST', body: { ids: [n.id] } });
    n.readAt = new Date().toISOString();
    unread.value = Math.max(0, unread.value - 1);
    toast(t('nt.markedRead'));
    refreshNotifications();
    if (tab.value === 'unread') load();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function dismiss(n: NotificationItem) {
  try {
    await api(`/api/notifications/${n.id}`, { method: 'DELETE' });
    items.value = items.value.filter((x) => x.id !== n.id);
    total.value = Math.max(0, total.value - 1);
    filtered.value = Math.max(0, filtered.value - 1);
    if (!n.readAt) unread.value = Math.max(0, unread.value - 1);
    toast(t('nt.removed'));
    refreshNotifications();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function readAll() {
  try {
    await api('/api/notifications/read-all', { method: 'POST' });
    toast(t('nt.markedRead'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function clear(scope: 'read' | 'all') {
  if (!await confirm(scope === 'all' ? t('nt.clearAll') : t('nt.clearRead'), t('nt.confirmClear'), true, t('c.delete'))) return;
  try {
    await api('/api/notifications/clear', { method: 'POST', body: { scope } });
    toast(t('nt.cleared'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
function open(n: NotificationItem) {
  if (!n.readAt) markRead(n);
  if (n.type.startsWith('friend.')) { go('user', 'friends'); return; }
  if (!n.resourceId) { toast(t('nt.resourceGone'), 'info'); return; }
  if (n.type.startsWith('share.')) { go('user', 'shares'); return; }
  go('user', n.resourceType === 'note' ? 'notes' : 'ledger');
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('nt.title') }}</h1><p>{{ t('nt.subtitle') }}</p></div>
      <div class="page-actions">
        <button class="btn" :disabled="!unread" @click="readAll"><Icon name="check" /> {{ t('nt.readAll') }}</button>
        <button class="btn" @click="load()"><Icon name="refresh" /> {{ t('c.refresh') }}</button>
      </div>
    </div>

    <div class="toolbar" style="justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div class="segmented">
        <button :class="{ active: tab === 'all' }" @click="switchTab('all')"><Icon name="list" /> {{ t('nt.tabAll') }} ({{ total }})</button>
        <button :class="{ active: tab === 'unread' }" @click="switchTab('unread')"><Icon name="bell" /> {{ t('nt.tabUnread') }} ({{ unread }})</button>
      </div>
      <div class="row" style="gap:8px">
        <button class="btn sm" @click="clear('read')"><Icon name="trash" /> {{ t('nt.clearRead') }}</button>
        <button class="btn sm" @click="clear('all')">{{ t('nt.clearAll') }}</button>
      </div>
    </div>

    <div v-if="loading" class="card" style="padding:16px"><div v-for="i in 4" :key="i" class="skeleton" style="height:56px;margin-bottom:10px" /></div>
    <EmptyState v-else-if="!items.length" icon="bell" :title="t('nt.empty')" :hint="t('nt.emptyHint')" />
    <div v-else class="nt-list">
      <div v-for="n in items" :key="n.id" class="nt-row" :class="{ unread: !n.readAt }">
        <span class="nt-icon" :class="notificationTone(n)"><Icon :name="notificationIcon(n)" :size="17" /></span>
        <span v-if="!n.readAt" class="nt-dot" />
        <div class="nt-main" style="cursor:pointer" @click="open(n)">
          <b>{{ notificationText(n, t) }}</b>
          <div class="nt-meta">
            <span>{{ n.actorName }}</span>
            <span v-if="n.resourceName">{{ n.resourceName }}</span>
            <span :title="formatDate(n.createdAt, true)">{{ relativeTime(n.createdAt) }}</span>
            <span v-if="n.count > 1">{{ t('nt.aggregated', { count: n.count }) }}</span>
          </div>
        </div>
        <div class="nt-actions">
          <button v-if="!n.readAt" class="icon-btn sm" :title="t('nt.markRead')" @click="markRead(n)"><Icon name="check" :size="15" /></button>
          <button class="icon-btn sm" style="color:var(--red)" :title="t('nt.remove')" @click="dismiss(n)"><Icon name="trash" :size="15" /></button>
        </div>
      </div>
    </div>

    <div v-if="items.length && !loading" class="row" style="justify-content:center;margin-top:14px">
      <button v-if="hasMore" class="btn sm" :disabled="loadingMore" @click="load(false)">{{ t('nt.loadMore') }}</button>
      <span v-else class="dim fs-12">{{ t('nt.noMore') }}</span>
    </div>
  </div>
</template>
