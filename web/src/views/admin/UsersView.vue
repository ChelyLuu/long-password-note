<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import StatCard from '../../components/StatCard.vue';
import Modal from '../../components/Modal.vue';
import Avatar from '../../components/Avatar.vue';
import EmptyState from '../../components/EmptyState.vue';
import { api } from '../../api';
import { session, confirm, toast, go } from '../../state';
import { t } from '../../locales';
import { formatDate, relativeTime, generateClientPassword } from '../../utils/format';
import type { User } from '../../types';

const users = ref<User[]>([]);
const loading = ref(true);
const query = ref('');
const roleFilter = ref('');
const modal = ref(false);
const editing = ref<User | null>(null);
const resetTarget = ref<User | null>(null);
const resetOpen = ref(false);
const saving = ref(false);

const emptyForm = () => ({ username: '', password: '', displayName: '', email: '', role: 'user' });
const form = reactive(emptyForm());
const resetPwd = ref('');

const filtered = computed(() => users.value.filter((u) => (!query.value.trim() || [u.username, u.displayName, u.email].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()))
  && (!roleFilter.value || u.role === roleFilter.value)));

async function load() {
  loading.value = true;
  try { users.value = await api<User[]>('/api/admin/users'); }
  catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
function openCreate() { editing.value = null; Object.assign(form, emptyForm()); modal.value = true; }
function openEdit(u: User) {
  editing.value = u;
  Object.assign(form, { username: u.username, password: '', displayName: u.displayName, email: u.email, role: u.role });
  modal.value = true;
}
async function save() {
  if (!form.username.trim() || (!editing.value && !form.password)) { toast(t('c.required'), 'error'); return; }
  saving.value = true;
  try {
    if (editing.value) await api(`/api/admin/users/${editing.value.id}`, { method: 'PUT', body: { displayName: form.displayName, email: form.email, role: form.role } });
    else await api('/api/admin/users', { method: 'POST', body: form });
    modal.value = false; toast(editing.value ? t('c.updated') : t('c.created')); await load();
  } catch (e: any) { toast(e.message, 'error'); }
  saving.value = false;
}
function openReset(u: User) { resetTarget.value = u; resetPwd.value = generateClientPassword(14); resetOpen.value = true; }
async function doReset() {
  if (!resetTarget.value) return;
  try { await api(`/api/admin/users/${resetTarget.value.id}/reset-password`, { method: 'POST', body: { password: resetPwd.value } }); toast(t('c.updated')); resetOpen.value = false; }
  catch (e: any) { toast(e.message, 'error'); }
}
async function toggle(u: User) {
  if (!await confirm(u.status === 'active' ? t('us.disable') : t('us.enable'), `${u.displayName} · ${u.username}`, false, t('c.confirm'))) return;
  try { await api(`/api/admin/users/${u.id}/toggle`, { method: 'POST' }); toast(t('c.updated')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function remove(u: User) {
  if (!await confirm(t('c.delete') + ' · ' + u.displayName, t('us.deleteConfirm'), true, t('c.delete'))) return;
  try { await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('us.title') }}</h1><p>{{ t('us.subtitle') }}</p></div>
      <div class="page-actions"><button class="btn" @click="load"><Icon name="refresh" /> {{ t('c.refresh') }}</button><button class="btn primary" @click="openCreate"><Icon name="userPlus" /> {{ t('us.add') }}</button></div>
    </div>

    <div class="grid g4 overview-stats mb-16">
      <StatCard icon="users" :label="t('ov.users')" :value="users.length" primary :loading="loading" />
      <StatCard icon="checkCircle" tone="green" :label="t('ov.active')" :value="users.filter(u => u.status === 'active').length" :loading="loading" />
      <StatCard icon="shieldCheck" tone="amber" :label="t('c.admin')" :value="users.filter(u => u.role === 'admin').length" :loading="loading" />
      <StatCard icon="activity" tone="blue" :label="t('us.online')" :value="users.filter(u => u.online).length" :loading="loading" />
    </div>

    <div class="toolbar">
      <div class="input-icon"><Icon name="search" /><input v-model="query" class="input" :placeholder="t('us.search')" /></div>
      <div class="segmented">
        <button :class="{ active: !roleFilter }" @click="roleFilter = ''">{{ t('c.all') }}</button>
        <button :class="{ active: roleFilter === 'admin' }" @click="roleFilter = 'admin'">{{ t('c.admin') }}</button>
        <button :class="{ active: roleFilter === 'user' }" @click="roleFilter = 'user'">{{ t('c.member') }}</button>
      </div>
      <div class="spacer" /><span class="dim fs-12">{{ filtered.length }} / {{ users.length }}</span>
    </div>

    <div class="card table-wrap">
      <div v-if="loading" class="card-body"><div v-for="i in 5" :key="i" class="skeleton" style="height:42px;margin-bottom:9px" /></div>
      <EmptyState v-else-if="!filtered.length" icon="users" :title="t('us.noResults')" :hint="t('c.emptyHint')" />
      <table v-else class="table">
        <thead><tr><th>{{ t('c.user') }}</th><th>{{ t('c.role') }}</th><th>{{ t('c.status') }}</th><th>{{ t('us.data') }}</th><th>{{ t('us.lastLogin') }}</th><th>{{ t('c.createdAt') }}</th><th></th></tr></thead>
        <tbody>
          <tr v-for="u in filtered" :key="u.id">
            <td>
              <div class="row">
                <Avatar :name="u.displayName" :color="u.avatarColor" :src="u.avatar" size="sm" />
                <div style="min-width:0"><div class="cell-strong">{{ u.displayName }} <span v-if="u.id === session.user?.id" class="tag accent">{{ t('profile.current') }}</span></div><div class="dim fs-12">@{{ u.username }} · {{ u.email || '—' }}</div></div>
              </div>
            </td>
            <td><span class="badge" :class="u.role === 'admin' ? 'accent' : ''">{{ u.role === 'admin' ? t('c.admin') : t('c.member') }}</span></td>
            <td><span class="us-status"><span class="badge" :class="u.status === 'active' ? 'success' : 'danger'">{{ u.status === 'active' ? t('c.active') : t('c.disabled') }}</span><span v-if="u.online" class="badge us-online">{{ t('us.online') }}</span></span></td>
            <td class="mono muted">{{ (u.counts?.vault || 0) + (u.counts?.ledger || 0) + (u.counts?.notes || 0) }}</td>
            <td class="dim nowrap">{{ u.lastLoginAt ? relativeTime(u.lastLoginAt) : t('c.never') }}</td>
            <td class="dim nowrap">{{ formatDate(u.createdAt) }}</td>
            <td><div class="td-actions">
              <button class="icon-btn sm" :title="t('us.resetPwd')" @click="openReset(u)"><Icon name="keySquare" :size="15" /></button>
              <button class="icon-btn sm" :title="t('c.edit')" @click="openEdit(u)"><Icon name="pencil" :size="15" /></button>
              <button class="icon-btn sm" :title="u.status === 'active' ? t('us.disable') : t('us.enable')" @click="toggle(u)"><Icon :name="u.status === 'active' ? 'userX' : 'checkCircle'" :size="15" /></button>
              <button class="icon-btn sm" style="color:var(--red)" :title="t('c.delete')" :disabled="u.id === session.user?.id" @click="remove(u)"><Icon name="trash" :size="15" /></button>
            </div></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="modal" :title="editing ? t('us.edit') : t('us.add')" @close="modal = false">
      <div class="form-grid">
        <div class="field"><label class="field-label">{{ t('us.username') }}<span class="req">*</span></label><input v-model="form.username" class="input" :disabled="!!editing" autocomplete="off" /></div>
        <div class="field"><label class="field-label">{{ t('us.displayName') }}</label><input v-model="form.displayName" class="input" /></div>
        <div class="field full"><label class="field-label">{{ t('auth.email') }} <span class="dim">{{ t('c.optional') }}</span></label><input v-model="form.email" class="input" type="email" /></div>
        <div class="field full"><label class="field-label">{{ t('c.role') }}</label>
          <div class="segmented" style="width:100%"><button style="flex:1;justify-content:center" :class="{ active: form.role === 'user' }" @click="form.role = 'user'">{{ t('c.member') }}</button><button style="flex:1;justify-content:center" :class="{ active: form.role === 'admin' }" @click="form.role = 'admin'">{{ t('c.admin') }}</button></div>
        </div>
        <div v-if="!editing" class="field full"><label class="field-label">{{ t('auth.password') }}<span class="req">*</span></label>
          <div class="row"><input v-model="form.password" class="input" autocomplete="new-password" /><button class="btn" @click="form.password = generateClientPassword(14)"><Icon name="wand" /> {{ t('us.generate') }}</button></div>
        </div>
      </div>
      <template #footer><button class="btn" @click="modal = false">{{ t('c.cancel') }}</button><button class="btn primary" :disabled="saving" @click="save"><Icon name="save" /> {{ t('c.save') }}</button></template>
    </Modal>

    <Modal :open="resetOpen" :title="t('us.resetPwd')" :subtitle="resetTarget?.displayName" @close="resetOpen = false">
      <div class="callout"><Icon name="info" /><span>{{ t('us.resetHint') }}</span></div>
      <div class="field mt-16"><label class="field-label">{{ t('us.newPwd') }}</label>
        <div class="row"><input v-model="resetPwd" class="input mono" /><button class="btn" @click="resetPwd = generateClientPassword(14)"><Icon name="wand" /></button></div>
      </div>
      <template #footer><button class="btn" @click="resetOpen = false">{{ t('c.cancel') }}</button><button class="btn primary" :disabled="!resetPwd" @click="doReset"><Icon name="check" /> {{ t('c.confirm') }}</button></template>
    </Modal>
  </div>
</template>
