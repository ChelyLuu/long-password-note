<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import Icon from './Icon.vue';
import Avatar from './Avatar.vue';
import EmptyState from './EmptyState.vue';
import { api } from '../api';
import { confirm, toast } from '../state';
import { t } from '../locales';
import { formatDate } from '../utils/format';
import type { FriendItem, FriendRelation, FriendsPayload } from '../types';

type Tab = 'friends' | 'incoming' | 'outgoing';
type RowKind = 'friend' | 'incoming' | 'outgoing';
interface Row {
  id: string;
  user: FriendItem;
  note: string;
  kind: RowKind;
}

const friends = ref<FriendItem[]>([]);
const incoming = ref<FriendRelation[]>([]);
const outgoing = ref<FriendRelation[]>([]);
const tab = ref<Tab>('friends');
const loading = ref(true);
const username = ref('');
const results = ref<FriendItem[]>([]);
const searching = ref(false);
const searched = ref(false);
const busyId = ref('');

const rows = computed<Row[]>(() => {
  if (tab.value === 'friends') {
    return friends.value.map((f) => ({
      id: f.relationId || f.id,
      user: f,
      note: t('fr.addedAt', { date: formatDate(f.createdAt, true) }),
      kind: 'friend' as RowKind
    }));
  }
  const rels = tab.value === 'incoming' ? incoming.value : outgoing.value;
  const kind: RowKind = tab.value === 'incoming' ? 'incoming' : 'outgoing';
  return rels.filter((r) => r.user).map((r) => ({
    id: r.id,
    user: r.user as FriendItem,
    note: tab.value === 'incoming' ? t('fr.requested') : t('fr.pending'),
    kind
  }));
});
const emptyTitle = computed(() => tab.value === 'friends' ? t('fr.emptyFriends')
  : tab.value === 'incoming' ? t('fr.emptyIncoming') : t('fr.emptyOutgoing'));

async function load() {
  loading.value = true;
  try {
    const data = await api<FriendsPayload>('/api/friends');
    friends.value = data.friends;
    incoming.value = data.incoming;
    outgoing.value = data.outgoing;
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
onMounted(load);

async function search() {
  const q = username.value.trim();
  if (!q) { toast(t('c.required'), 'error'); return; }
  searching.value = true;
  searched.value = true;
  try {
    results.value = await api<FriendItem[]>(`/api/users?q=${encodeURIComponent(q)}`);
  } catch (e: any) { toast(e.message, 'error'); }
  searching.value = false;
}
async function addRequest(u: FriendItem) {
  busyId.value = u.id;
  try {
    await api('/api/friends/requests', { method: 'POST', body: { username: u.username } });
    toast(t('fr.sent'));
    username.value = '';
    results.value = [];
    searched.value = false;
    tab.value = 'outgoing';
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  busyId.value = '';
}
async function accept(id: string) {
  busyId.value = id;
  try {
    await api(`/api/friends/${id}/accept`, { method: 'POST' });
    toast(t('fr.becameFriends'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  busyId.value = '';
}
async function deleteRelation(id: string, kind: RowKind) {
  if (kind === 'friend' && !await confirm(t('fr.remove'), t('fr.removeConfirm'), true, t('fr.remove'))) return;
  busyId.value = id;
  try {
    await api(`/api/friends/${id}`, { method: 'DELETE' });
    toast(t(kind === 'friend' ? 'fr.removed' : kind === 'incoming' ? 'fr.declined' : 'fr.withdrawn'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  busyId.value = '';
}
function relationLabel(u: FriendItem) {
  if (u.relation === 'accepted') return t('fr.accepted');
  if (u.relation === 'pending-in') return t('fr.pendingIn');
  if (u.relation === 'pending-out') return t('fr.pendingOut');
  return '';
}
</script>

<template>
  <div>
    <div class="card" style="padding:16px;margin-bottom:16px">
      <div class="section-title" style="margin:0 0 10px"><Icon name="userPlus" /> {{ t('fr.add') }}</div>
      <div class="row" style="gap:10px">
        <input v-model="username" class="input" style="flex:1;min-width:0" :placeholder="t('fr.username')" @keyup.enter="search" />
        <button class="btn primary" :disabled="searching" @click="search"><Icon name="search" /> {{ t('fr.search') }}</button>
      </div>
      <div class="field-hint" style="margin-top:8px">{{ t('fr.hint') }}</div>
      <div v-if="searched" style="margin-top:12px">
        <div v-if="!results.length" class="share-empty">{{ t('fr.emptySearch') }}</div>
        <div v-for="u in results" :key="u.id" class="share-row">
          <Avatar :name="u.displayName" :color="u.avatarColor" :src="u.avatar" />
          <div class="sr-main"><b>{{ u.displayName }}</b><span>@{{ u.username }}</span></div>
          <span v-if="u.relation && u.relation !== 'none'" class="badge" :class="u.relation === 'accepted' ? 'success' : 'warning'">
            {{ relationLabel(u) }}
          </span>
          <button v-else class="btn sm primary" :disabled="busyId === u.id" @click="addRequest(u)">
            <Icon name="userPlus" /> {{ t('fr.add') }}
          </button>
        </div>
      </div>
    </div>

    <div class="toolbar">
      <div class="segmented">
        <button :class="{ active: tab === 'friends' }" @click="tab = 'friends'"><Icon name="users" /> {{ t('fr.tabFriends') }} ({{ friends.length }})</button>
        <button :class="{ active: tab === 'incoming' }" @click="tab = 'incoming'"><Icon name="mail" /> {{ t('fr.tabIncoming') }} ({{ incoming.length }})</button>
        <button :class="{ active: tab === 'outgoing' }" @click="tab = 'outgoing'"><Icon name="clock" /> {{ t('fr.tabOutgoing') }} ({{ outgoing.length }})</button>
      </div>
    </div>

    <div v-if="loading" class="card" style="padding:16px"><div v-for="i in 4" :key="i" class="skeleton" style="height:52px;margin-bottom:10px" /></div>
    <EmptyState v-else-if="!rows.length" icon="users" :title="emptyTitle" :hint="t('fr.hint')" />
    <div v-else class="card" style="padding:4px 16px">
      <div v-for="r in rows" :key="r.id" class="share-row share-row-lg friend-row">
        <Avatar :name="r.user.displayName" :color="r.user.avatarColor" :src="r.user.avatar" />
        <div class="sr-main">
          <b>{{ r.user.displayName }} <span class="dim fs-12">@{{ r.user.username }}</span></b>
          <span>{{ r.note }}</span>
        </div>
        <div class="friend-actions">
          <template v-if="r.kind === 'incoming'">
            <button class="btn sm primary" :disabled="busyId === r.id" @click="accept(r.id)"><Icon name="check" /> {{ t('fr.accept') }}</button>
            <button class="btn sm" :disabled="busyId === r.id" @click="deleteRelation(r.id, 'incoming')"><Icon name="x" /> {{ t('fr.reject') }}</button>
          </template>
          <template v-else-if="r.kind === 'outgoing'">
            <span class="badge warning">{{ t('fr.pending') }}</span>
            <button class="btn sm" :disabled="busyId === r.id" @click="deleteRelation(r.id, 'outgoing')"><Icon name="x" /> {{ t('fr.cancel') }}</button>
          </template>
          <template v-else>
            <span class="badge success">{{ t('fr.accepted') }}</span>
            <button class="btn sm" :disabled="busyId === r.id" @click="deleteRelation(r.id, 'friend')"><Icon name="userX" /> {{ t('fr.remove') }}</button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>
