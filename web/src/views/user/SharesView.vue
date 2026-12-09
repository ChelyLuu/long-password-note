<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import EmptyState from '../../components/EmptyState.vue';
import ShareDialog from '../../components/ShareDialog.vue';
import FriendsPanel from '../../components/FriendsPanel.vue';
import { api } from '../../api';
import { confirm, toast, go, session, route } from '../../state';
import { t } from '../../locales';
import { formatDate } from '../../utils/format';
import { syncMyNativeReminders } from '../../push';
import type { ShareItem, ResourceType } from '../../types';

const outgoing = ref<ShareItem[]>([]);
const incoming = ref<ShareItem[]>([]);
const tab = ref<'incoming' | 'outgoing' | 'friends'>(route.value.page === 'friends' ? 'friends' : 'incoming');
const loading = ref(true);
const dialog = ref(false);
const current = ref<ShareItem | null>(null);

const list = computed(() => (tab.value === 'incoming' ? incoming.value : outgoing.value));
const legacyCount = computed(() => [...outgoing.value, ...incoming.value].filter((s) => s.isFriend === false).length);
const canManage = computed(() => !!current.value && current.value.ownerId === session.user?.id);
const isFriendsTab = computed(() => tab.value === 'friends');
watch(tab, () => { dialog.value = false; current.value = null; });
// 好友管理已并入共享中心：从 user/friends 进入时默认显示好友 Tab
watch(() => route.value.page, (p) => {
  if (p === 'friends') { tab.value = 'friends'; dialog.value = false; current.value = null; }
});

async function load() {
  loading.value = true;
  try {
    const data = await api<{ outgoing: ShareItem[]; incoming: ShareItem[] }>('/api/shares');
    outgoing.value = data.outgoing;
    incoming.value = data.incoming;
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
onMounted(load);

function openShare(s: ShareItem) { current.value = s; dialog.value = true; }
function openResource(s: ShareItem) {
  if (s.resourceType === 'book') {
    localStorage.setItem('lpn.book', s.resourceId);
    go('user', 'ledger');
  } else {
    localStorage.setItem('lpn.note', s.resourceId);
    go('user', 'notes');
  }
}
async function remove(s: ShareItem) {
  const leaving = tab.value === 'incoming';
  const title = leaving ? t('share.leave') : t('share.remove');
  if (!await confirm(title, leaving ? t('share.leaveConfirm') : t('share.removeConfirm'), true, title)) return;
  try {
    if (leaving) await api(`/api/shares/${s.id}/leave`, { method: 'POST' });
    else await api(`/api/shares/${s.id}`, { method: 'DELETE' });
    toast(leaving ? t('share.left') : t('share.removed'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function accept(s: ShareItem) {
  try {
    await api(`/api/shares/${s.id}/accept`, { method: 'POST' });
    toast(t('share.accepted'), 'success');
    // 接受后立刻同步本机提醒（特别是备忘类型，家人设备到点要响）
    syncMyNativeReminders();
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function reject(s: ShareItem) {
  if (!await confirm(t('share.reject'), t('share.rejectConfirm'), true, t('share.reject'))) return;
  try {
    await api(`/api/shares/${s.id}/reject`, { method: 'POST' });
    toast(t('share.rejected'), 'info');
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}
function isPending(s: ShareItem) { return s.status === 'pending'; }
function canOpen(s: ShareItem) { return !isPending(s); } // pending 时 accessLevel 返回 null，打不开
const resourceLabel = (type: ResourceType) => type === 'book' ? t('share.book') : t('share.note');
function onGoFriends() { dialog.value = false; tab.value = 'friends'; }
</script>

<template>
  <div class="page">
    <div class="page-head share-head">
      <div>
        <h1>{{ t('share.center.title') }}<button class="icon-btn sm share-refresh-inline" :title="t('c.refresh')" :aria-label="t('c.refresh')" @click="load"><Icon name="refresh" :size="15" /></button></h1>
        <p>{{ t('share.center.subtitle') }}</p>
      </div>
      <div class="page-actions share-refresh-block">
        <button class="btn" @click="load"><Icon name="refresh" /> {{ t('c.refresh') }}</button>
      </div>
    </div>

    <div class="toolbar">
      <div class="segmented">
        <button :class="{ active: tab === 'incoming' }" @click="tab = 'incoming'"><Icon name="share" /> {{ t('share.incoming') }} ({{ incoming.length }})</button>
        <button :class="{ active: tab === 'outgoing' }" @click="tab = 'outgoing'"><Icon name="share2" /> {{ t('share.outgoing') }} ({{ outgoing.length }})</button>
        <button :class="{ active: tab === 'friends' }" @click="tab = 'friends'"><Icon name="users" /> {{ t('nav.friends') }}</button>
      </div>
    </div>

    <template v-if="isFriendsTab">
      <FriendsPanel />
    </template>
    <template v-else>
      <div v-if="legacyCount" class="share-tip" style="margin-bottom:12px">
        <Icon name="info" :size="16" />
        <span>{{ t('share.legacyTip') }}</span>
      </div>

      <div v-if="loading" class="card" style="padding:16px"><div v-for="i in 4" :key="i" class="skeleton" style="height:52px;margin-bottom:10px" /></div>
      <EmptyState v-else-if="!list.length" icon="share" :title="tab === 'incoming' ? t('share.emptyIncoming') : t('share.emptyOutgoing')"
        :hint="t('share.subtitle')" />
      <div v-else class="card" style="padding:4px 16px">
        <div v-for="s in list" :key="s.id" class="share-row share-row-lg">
          <div class="sr-icon" :class="s.resourceType"><Icon :name="s.resourceType === 'book' ? 'book' : 'note'" :size="18" /></div>
          <div class="sr-main">
            <b>{{ s.resourceName }}</b>
            <span>
              {{ resourceLabel(s.resourceType) }} ·
              {{ tab === 'incoming' ? t('share.sharedBy', { name: s.ownerName }) : t('share.sharedTo', { name: s.displayName }) }}
              · {{ formatDate(s.createdAt, true) }}
              <span v-if="isPending(s)" class="badge warning" style="margin-left:6px">{{ t('share.pending') }}</span>
            </span>
          </div>
          <span class="badge" :class="s.permission === 'edit' ? 'accent' : 'info'">
            {{ s.permission === 'edit' ? t('share.edit') : t('share.read') }}
          </span>
          <span v-if="s.isFriend === false" class="badge warning">{{ t('share.notFriend') }}</span>

          <!-- pending incoming：同意/拒绝，没有打开/管理/退出（pending 不可访问） -->
          <template v-if="tab === 'incoming' && isPending(s)">
            <button class="btn sm" @click="accept(s)"><Icon name="check" /> {{ t('share.accept') }}</button>
            <button class="btn sm" style="color:var(--red)" @click="reject(s)"><Icon name="close" /> {{ t('share.reject') }}</button>
          </template>
          <!-- accepted incoming：打开 + 退出 -->
          <template v-else-if="tab === 'incoming'">
            <button class="btn sm" @click="openResource(s)"><Icon name="external" /> {{ s.resourceType === 'book' ? t('share.openBook') : t('share.openNote') }}</button>
            <button class="icon-btn sm" style="color:var(--red)" :title="t('share.leave')" @click="remove(s)"><Icon name="trash" :size="15" /></button>
          </template>
          <!-- outgoing：pending 时对方还没接受，隐藏"打开" -->
          <template v-else>
            <button v-if="canOpen(s)" class="btn sm" @click="openResource(s)"><Icon name="external" /> {{ s.resourceType === 'book' ? t('share.openBook') : t('share.openNote') }}</button>
            <button class="btn sm" @click="openShare(s)"><Icon name="sliders" /> {{ tab === 'outgoing' ? t('share.manage') : t('share.permission') }}</button>
            <button class="icon-btn sm" style="color:var(--red)" :title="t('share.remove')" @click="remove(s)"><Icon name="trash" :size="15" /></button>
          </template>
        </div>
      </div>
    </template>

    <ShareDialog v-if="current" :open="dialog" :resource-type="current.resourceType" :resource-id="current.resourceId"
      :resource-name="current.resourceName" :can-manage="canManage" :owner-name="current.ownerName"
      :permission="current.permission"
      @close="dialog = false" @changed="load" @goFriends="onGoFriends" />
  </div>
</template>
