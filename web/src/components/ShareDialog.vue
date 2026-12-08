<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import Avatar from './Avatar.vue';
import SelectMenu from './SelectMenu.vue';
import BookLedgerEntitiesPanel from './BookLedgerEntitiesPanel.vue';
import { api } from '../api';
import { toast, confirm } from '../state';
import { t } from '../locales';
import { formatDate } from '../utils/format';
import type { ShareItem, FriendItem, FriendsPayload, ResourceType, SharePermission, SelectOption, BookItem } from '../types';

const props = defineProps<{
  open: boolean;
  resourceType: ResourceType;
  resourceId: string;
  resourceName: string;
  canManage: boolean;
  ownerName?: string;
  permission?: SharePermission;
  initialTab?: 'members' | 'entities';
}>();
const emit = defineEmits<{ close: []; changed: []; goFriends: [] }>();

const shares = ref<ShareItem[]>([]);
const friends = ref<FriendItem[]>([]);
const book = ref<BookItem | null>(null);
const tab = ref<'members' | 'entities'>('members');
const loading = ref(false);
const busy = ref(false);
const selectedFriend = ref('');
const permission = ref<Exclude<SharePermission, 'owner'>>('read');

const sharedUsernames = computed(() => new Set(shares.value.map((s) => s.username)));
const friendOptions = computed<SelectOption[]>(() => friends.value.map((f) => ({
  value: f.username,
  label: f.displayName,
  description: sharedUsernames.value.has(f.username)
    ? `@${f.username} · ${t('share.alreadyShared')}` : `@${f.username}`,
  icon: 'user',
  color: f.avatarColor,
  disabled: sharedUsernames.value.has(f.username)
})));
const permissionOptions = computed<SelectOption[]>(() => [
  { value: 'read', label: t('share.read'), icon: 'eye', description: t('share.readHint') },
  { value: 'edit', label: t('share.edit'), icon: 'pencil', description: t('share.editHint') }
]);
const legacyCount = computed(() => shares.value.filter((s) => s.isFriend === false).length);
const activeHint = computed(() => permission.value === 'read' ? t('share.readHint') : t('share.editHint'));
const canAdd = computed(() => props.canManage && !!selectedFriend.value && !busy.value && friends.value.length > 0);
const resourceLabel = computed(() => props.resourceType === 'book' ? t('share.book') : t('share.note'));
const resourceIcon = computed(() => props.resourceType === 'book' ? 'book' : 'note');
const myLevel = computed(() => props.permission === 'edit' ? 'edit' : 'read');
// 账簿的账户 / 分类属于协作配置：账簿所有者与可写成员都可在「账户与分类」页签维护
const isBookResource = computed(() => props.resourceType === 'book' && !!book.value && Array.isArray(book.value.accounts));
const canWriteBook = computed(() => props.canManage || props.permission === 'edit');

async function load() {
  if (!props.resourceId) return;
  loading.value = true;
  try {
    const [data, friendData, books] = await Promise.all([
      api<{ outgoing: ShareItem[]; incoming: ShareItem[] }>('/api/shares'),
      api<FriendsPayload>('/api/friends'),
      props.resourceType === 'book' ? api<BookItem[]>('/api/books') : Promise.resolve(null)
    ]);
    shares.value = data.outgoing.filter((s) => s.resourceType === props.resourceType && s.resourceId === props.resourceId);
    friends.value = friendData.friends;
    if (books) book.value = books.find((b) => b.id === props.resourceId) || null;
    if (selectedFriend.value && sharedUsernames.value.has(selectedFriend.value)) selectedFriend.value = '';
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
watch(() => [props.open, props.resourceId, props.canManage], () => {
  if (props.open) {
    selectedFriend.value = '';
    permission.value = 'read';
    tab.value = props.initialTab === 'entities' ? 'entities' : 'members';
    load();
  }
}, { immediate: true });

async function onEntitiesChanged() {
  await load();
  emit('changed');
}

async function add() {
  if (!canAdd.value) return;
  busy.value = true;
  try {
    await api('/api/shares', {
      method: 'POST',
      body: { resourceType: props.resourceType, resourceId: props.resourceId, username: selectedFriend.value, permission: permission.value }
    });
    selectedFriend.value = '';
    toast(t('share.added'));
    emit('changed');
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  busy.value = false;
}
async function changePermission(s: ShareItem, value: string) {
  if (!props.canManage || busy.value || value === s.permission || value === 'owner') return;
  busy.value = true;
  try {
    await api(`/api/shares/${s.id}`, { method: 'PUT', body: { permission: value } });
    toast(t('share.saved'));
    emit('changed');
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  busy.value = false;
}
async function remove(s: ShareItem) {
  if (!props.canManage) return;
  if (!await confirm(t('share.remove'), t('share.removeConfirm'), true, t('share.remove'))) return;
  busy.value = true;
  try {
    await api(`/api/shares/${s.id}`, { method: 'DELETE' });
    toast(t('share.removed'));
    emit('changed');
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  busy.value = false;
}
function goFriends() {
  emit('goFriends');
}
</script>

<template>
  <Modal :open="open" width="wide" :title="t('share.title')" :subtitle="t('share.subtitle')" @close="emit('close')">
    <div class="share-resource">
      <div class="sr-icon" :class="resourceType"><Icon :name="resourceIcon" :size="18" /></div>
      <div class="sr-main">
        <b>{{ resourceName }}</b>
        <span>{{ resourceLabel }}<template v-if="!canManage && ownerName"> · {{ t('share.owner') }} {{ ownerName }}</template></span>
      </div>
      <span v-if="canManage" class="badge info"><Icon name="users" :size="12" /> {{ t('share.friendCount', { n: friends.length }) }}</span>
    </div>

    <div v-if="isBookResource" class="row mb-16" style="gap:12px">
      <button class="btn sm" :class="{ primary: tab === 'members' }" @click="tab = 'members'"><Icon name="users" :size="14" /> {{ t('share.tabMembers') }}</button>
      <button class="btn sm" :class="{ primary: tab === 'entities' }" @click="tab = 'entities'"><Icon name="wallet" :size="14" /> {{ t('share.tabEntities') }}</button>
    </div>

    <div v-if="tab === 'entities' && book" class="share-section">
      <BookLedgerEntitiesPanel :book="book" :can-write="canWriteBook" @changed="onEntitiesChanged" />
    </div>

    <template v-if="tab === 'members' && !canManage">
      <div class="share-viewonly">
        <span class="sv-icon" :class="myLevel"><Icon :name="myLevel === 'edit' ? 'pencil' : 'eye'" :size="20" /></span>
        <div class="sv-main">
          <span class="dim fs-12">{{ t('share.currentPermission') }}</span>
          <b>{{ myLevel === 'edit' ? t('share.edit') : t('share.read') }}</b>
          <p>{{ myLevel === 'edit' ? t('share.editHint') : t('share.readHint') }}</p>
        </div>
      </div>
      <div class="share-tip"><Icon name="info" :size="16" /><span>{{ t('share.viewOnlyDesc') }} · {{ t('share.readOnlyTip') }}</span></div>
    </template>

    <template v-else-if="tab === 'members'">
      <div class="share-section">
        <div class="share-section-head">
          <div>
            <div class="share-section-title">{{ t('share.addShare') }}</div>
            <div class="share-section-sub">{{ t('share.onlyFriends') }}</div>
          </div>
        </div>

        <div class="field">
          <label class="field-label">{{ t('share.selectFriend') }}</label>
          <SelectMenu v-if="friends.length" v-model="selectedFriend" :options="friendOptions"
            :placeholder="t('share.selectFriend')" icon="users" :aria-label="t('share.selectFriend')" />
          <div v-else class="share-nofriend">
            <Icon name="userPlus" :size="18" />
            <span>{{ t('share.noFriendsYet') }}</span>
            <button class="btn sm primary" @click="goFriends">{{ t('share.goFriends') }}</button>
          </div>
        </div>

        <div class="field" style="margin-top:14px">
          <label class="field-label">{{ t('share.permission') }}</label>
          <div class="share-perm-grid">
            <button type="button" class="share-perm-card" :class="{ active: permission === 'read' }" @click="permission = 'read'">
              <span class="sp-icon"><Icon name="eye" :size="16" /></span>
              <span class="sp-text"><b>{{ t('share.read') }}</b><small>{{ t('share.readShort') }}</small></span>
            </button>
            <button type="button" class="share-perm-card" :class="{ active: permission === 'edit' }" @click="permission = 'edit'">
              <span class="sp-icon"><Icon name="pencil" :size="16" /></span>
              <span class="sp-text"><b>{{ t('share.edit') }}</b><small>{{ t('share.editShort') }}</small></span>
            </button>
          </div>
          <span v-if="permission === 'edit'" class="field-hint" style="display:block;margin-top:7px">{{ activeHint }}</span>
        </div>

        <div class="share-add-foot">
          <span class="hint">{{ t('share.addFootHint') }}</span>
          <button class="btn primary" :disabled="!canAdd" @click="add"><Icon name="userPlus" /> {{ t('share.addShare') }}</button>
        </div>
      </div>

      <div class="share-section">
        <div class="share-section-head">
          <div class="share-section-title">{{ t('share.list') }} <span class="dim fs-12">{{ shares.length }}</span></div>
        </div>
        <div v-if="legacyCount" class="share-legacy-note">
          <Icon name="alert" :size="15" /><span>{{ t('share.legacyTip') }}</span>
        </div>
        <div v-if="loading" class="share-empty-new">
          <span class="se-icon"><Icon name="loader" :size="18" /></span>
          <span>{{ t('share.loading') }}</span>
        </div>
        <div v-else-if="!shares.length" class="share-empty-new">
          <span class="se-icon"><Icon name="share" :size="18" /></span>
          <b>{{ t('share.empty') }}</b>
          <span>{{ friends.length ? t('share.emptyHint') : t('share.noFriendsYet') }}</span>
          <button v-if="!friends.length" class="btn sm" @click="goFriends"><Icon name="userPlus" /> {{ t('share.goFriends') }}</button>
        </div>
        <div v-else class="share-list">
          <div v-for="s in shares" :key="s.id" class="share-list-row">
            <Avatar :name="s.displayName" :color="s.avatarColor" :src="s.avatar" />
            <div class="sr-main">
              <b>{{ s.displayName }} <span v-if="s.isFriend === false" class="badge warning">{{ t('share.notFriend') }}</span></b>
              <span>@{{ s.username }} · {{ formatDate(s.createdAt) }}</span>
            </div>
            <SelectMenu v-if="s.isFriend !== false" size="sm" :model-value="s.permission" :options="permissionOptions"
              :aria-label="t('share.permission')" @update:model-value="changePermission(s, $event)" />
            <span v-else class="badge info">{{ s.permission === 'edit' ? t('share.edit') : t('share.read') }}</span>
            <button class="icon-btn sm" style="color:var(--red)" :title="t('share.remove')" @click="remove(s)"><Icon name="trash" :size="15" /></button>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <button class="btn ghost share-manage-friends" style="margin-right:auto" @click="goFriends"><Icon name="users" /> {{ t('share.manageFriends') }}</button>
      <button class="btn" @click="emit('close')">{{ t('c.close') }}</button>
    </template>
  </Modal>
</template>
