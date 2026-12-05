<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import Modal from './Modal.vue';
import SelectMenu from './SelectMenu.vue';
import { api } from '../api';
import { confirm, session, toast } from '../state';
import { t } from '../locales';
import { LEDGER_ICON_OPTIONS } from '../utils/ledgerIcons';
import type { BookAccount, BookCategory, BookItem, SelectOption } from '../types';

// 账簿级账户 / 分类维护面板：嵌入分享设置，供共享账簿的协作成员使用
const props = defineProps<{
  book: BookItem | null;
  canWrite: boolean;
}>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const tab = ref<'accounts' | 'expense' | 'income'>('accounts');
const myId = computed(() => session.user?.id || '');
const isBookOwner = computed(() => props.book?.permission === 'owner');
const accounts = computed<BookAccount[]>(() => props.book?.accounts || []);
const categories = computed<BookCategory[]>(() => {
  if (tab.value === 'accounts') return [];
  return props.book?.categories?.[tab.value] || [];
});

const addName = ref('');
const addIcon = ref('wallet');
const addOwner = ref('shared');
const editId = ref('');
const editName = ref('');
const editIcon = ref('wallet');
// 删除被引用的账户 / 分类时：后端返回 409，前端弹出「合并到其他项」弹窗，合并后再删除
const merge = ref<null | { kind: 'account' | 'category'; id: string; name: string; message: string }>(null);
const mergeToId = ref('');
const merging = ref(false);

function resetForms() {
  addName.value = '';
  addIcon.value = tab.value === 'income' ? 'briefcase' : tab.value === 'expense' ? 'receipt' : 'wallet';
  addOwner.value = 'shared';
  editId.value = '';
}
watch(() => props.book?.id, () => { tab.value = 'accounts'; resetForms(); });

const ownerOptions = computed<SelectOption[]>(() => [
  { value: 'shared', label: t('ledger.sharedAccount'), icon: 'users' },
  { value: myId.value, label: t('ledger.myAccount'), icon: 'wallet' }
]);

function ownerText(a: BookAccount) {
  if (a.ownerId === 'shared') return t('ledger.sharedAccount');
  if (a.ownerId === myId.value) return t('ledger.myAccount');
  return a.ownerName || '—';
}
function canManageAccount(a: BookAccount) {
  return isBookOwner.value || a.ownerId === myId.value;
}
function startEdit(item: { id: string; name: string; icon: string }) {
  editId.value = item.id;
  editName.value = item.name;
  editIcon.value = item.icon || 'wallet';
}
async function post(path: string, body: Record<string, unknown>) {
  if (!props.book) return null;
  try {
    const res = await api(`/api/books/${props.book.id}${path}`, { method: 'POST', body });
    emit('changed');
    return res;
  } catch (e: any) { toast(e.message, 'error'); return null; }
}
async function put(path: string, body: Record<string, unknown>) {
  if (!props.book) return null;
  try {
    const res = await api(`/api/books/${props.book.id}${path}`, { method: 'PUT', body });
    emit('changed');
    return res;
  } catch (e: any) { toast(e.message, 'error'); return null; }
}
async function del(path: string, label: string, kind: 'account' | 'category') {
  if (!props.book) return;
  if (!(await confirm(t('c.delete'), label, true))) return;
  const sourceId = path.slice(path.lastIndexOf('/') + 1);
  try {
    await api(`/api/books/${props.book.id}${path}`, { method: 'DELETE' });
    emit('changed');
  } catch (e: any) {
    // 被账目引用（409）：不再死锁，改为让用户选「合并到」目标后删除
    if (e?.status === 409) {
      merge.value = { kind, id: sourceId, name: label, message: e.message || t('ledger.mergeHint') };
      mergeToId.value = '';
    } else {
      toast(e.message, 'error');
    }
  }
}
const mergeTargets = computed<SelectOption[]>(() => {
  if (!merge.value) return [];
  if (merge.value.kind === 'account') {
    return accounts.value
      .filter((a) => a.id !== merge.value!.id && canManageAccount(a))
      .map((a) => ({ value: a.id, label: `${a.name}（${ownerText(a)}）`, icon: a.icon }));
  }
  return categories.value
    .filter((c) => c.id !== merge.value!.id)
    .map((c) => ({ value: c.id, label: c.name, icon: c.icon }));
});
async function confirmMerge() {
  if (!props.book || !merge.value || !mergeToId.value) return;
  merging.value = true;
  const { kind, id } = merge.value;
  const path = kind === 'account' ? `/accounts/${id}` : `/categories/${id}`;
  try {
    const res: any = await api(`/api/books/${props.book.id}${path}`, { method: 'DELETE', body: { mergeToId: mergeToId.value } });
    const count = res?.merged ?? 0;
    merge.value = null;
    mergeToId.value = '';
    emit('changed');
    toast(t('ledger.mergedDone', { count }));
  } catch (e: any) {
    toast(e.message, 'error');
  } finally {
    merging.value = false;
  }
}
function cancelMerge() { merge.value = null; mergeToId.value = ''; }

async function addAccount() {
  const name = addName.value.trim();
  if (!name) return;
  const res = await post('/accounts', { name, icon: addIcon.value, ownerId: addOwner.value });
  if (res) { addName.value = ''; }
}
async function saveAccount() {
  const name = editName.value.trim();
  if (!name) return;
  const res = await put(`/accounts/${editId.value}`, { name, icon: editIcon.value });
  if (res) editId.value = '';
}
async function addCategory() {
  if (tab.value === 'accounts') return;
  const name = addName.value.trim();
  if (!name) return;
  const res = await post('/categories', { type: tab.value, name, icon: addIcon.value });
  if (res) { addName.value = ''; }
}
async function saveCategory(cat: BookCategory | undefined) {
  const name = editName.value.trim();
  if (!name || !cat) return;
  const res = await put(`/categories/${cat.id}`, { name, icon: editIcon.value });
  if (res) editId.value = '';
}
function saveEdit() {
  if (tab.value === 'accounts') return saveAccount();
  return saveCategory(categories.value.find((c) => c.id === editId.value));
}
function switchTab(next: 'accounts' | 'expense' | 'income') {
  tab.value = next;
  resetForms();
}
</script>

<template>
  <div>
    <div class="row mb-16" style="gap:8px;flex-wrap:wrap">
      <button class="btn sm" :class="{ primary: tab === 'accounts' }" @click="switchTab('accounts')"><Icon name="wallet" :size="14" /> {{ t('c.account') }}</button>
      <button class="btn sm" :class="{ primary: tab === 'expense' }" @click="switchTab('expense')"><Icon name="cart" :size="14" /> {{ t('c.expense') }}</button>
      <button class="btn sm" :class="{ primary: tab === 'income' }" @click="switchTab('income')"><Icon name="briefcase" :size="14" /> {{ t('c.income') }}</button>
    </div>

    <template v-if="tab === 'accounts'">
      <div class="tag-list">
        <div v-for="a in accounts" :key="a.id" class="tag-chip">
          <span class="tag-chip-icon"><Icon :name="a.icon || 'wallet'" :size="14" /></span>
          <span class="tag-chip-name">{{ a.name }}</span>
          <span class="badge" style="margin-left:2px">{{ ownerText(a) }}</span>
          <span v-if="canManageAccount(a)" class="tag-chip-actions">
            <button type="button" class="tag-btn" :title="t('c.edit')" @click="startEdit(a)"><Icon name="pencil" :size="12" /></button>
            <button type="button" class="tag-btn danger" :title="t('c.delete')" @click="del(`/accounts/${a.id}`, a.name, 'account')"><Icon name="trash" :size="12" /></button>
          </span>
        </div>
        <span v-if="!accounts.length" class="field-hint">{{ t('c.empty') }}</span>
      </div>
      <div v-if="canWrite" class="row mt-16" style="gap:8px;flex-wrap:wrap">
        <input v-model="addName" class="input" style="flex:1;min-width:120px" :placeholder="t('ledger.accountName')" @keydown.enter.prevent="addAccount" />
        <SelectMenu v-model="addIcon" :options="LEDGER_ICON_OPTIONS" style="width:130px" />
        <SelectMenu v-model="addOwner" :options="ownerOptions" style="width:120px" />
        <button class="btn sm primary" :disabled="!addName.trim()" @click="addAccount"><Icon name="plus" :size="14" /> {{ t('c.add') }}</button>
      </div>
    </template>

    <template v-else>
      <div class="tag-list">
        <div v-for="c in categories" :key="c.id" class="tag-chip">
          <span class="tag-chip-icon"><Icon :name="c.icon || 'receipt'" :size="14" /></span>
          <span class="tag-chip-name">{{ c.name }}</span>
          <span v-if="isBookOwner" class="tag-chip-actions">
            <button type="button" class="tag-btn" :title="t('c.edit')" @click="startEdit(c)"><Icon name="pencil" :size="12" /></button>
            <button type="button" class="tag-btn danger" :title="t('c.delete')" @click="del(`/categories/${c.id}`, c.name, 'category')"><Icon name="trash" :size="12" /></button>
          </span>
        </div>
        <span v-if="!categories.length" class="field-hint">{{ t('c.empty') }}</span>
      </div>
      <div v-if="canWrite" class="row mt-16" style="gap:8px;flex-wrap:wrap">
        <input v-model="addName" class="input" style="flex:1;min-width:120px" :placeholder="t('ledger.categoryName')" @keydown.enter.prevent="addCategory" />
        <SelectMenu v-model="addIcon" :options="LEDGER_ICON_OPTIONS" style="width:130px" />
        <button class="btn sm primary" :disabled="!addName.trim()" @click="addCategory"><Icon name="plus" :size="14" /> {{ t('c.add') }}</button>
      </div>
    </template>

    <div v-if="editId" class="row mt-16" style="gap:8px;flex-wrap:wrap">
      <input v-model="editName" class="input" style="flex:1;min-width:120px" :placeholder="t('c.name')" @keydown.enter.prevent="saveEdit" />
      <SelectMenu v-model="editIcon" :options="LEDGER_ICON_OPTIONS" style="width:130px" />
      <button class="btn sm primary" :disabled="!editName.trim()" @click="saveEdit"><Icon name="check" :size="14" /> {{ t('c.save') }}</button>
      <button class="btn sm" @click="editId = ''">{{ t('c.cancel') }}</button>
    </div>

    <Modal :open="!!merge" :title="t('ledger.mergeTitle')" :subtitle="merge?.message" @close="cancelMerge">
      <label class="field-label">{{ t('ledger.mergeTo') }}</label>
      <SelectMenu v-model="mergeToId" :options="mergeTargets" style="width:100%" />
      <p v-if="merge && !mergeTargets.length" class="field-hint">{{ t('c.empty') }}</p>
      <template #footer>
        <button class="btn" @click="cancelMerge">{{ t('c.cancel') }}</button>
        <button class="btn primary danger" :disabled="!mergeToId || merging" @click="confirmMerge">
          <Icon name="trash" :size="14" /> {{ t('c.delete') }}
        </button>
      </template>
    </Modal>
  </div>
</template>
