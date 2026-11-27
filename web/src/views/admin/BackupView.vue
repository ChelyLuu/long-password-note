<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import StatCard from '../../components/StatCard.vue';
import EmptyState from '../../components/EmptyState.vue';
import Modal from '../../components/Modal.vue';
import { api, downloadBackup, getSecretKey, importSecretKey, saveBlob } from '../../api';
import { confirm, toast, signOut, go } from '../../state';
import { t } from '../../locales';
import { bytes, formatDate, relativeTime, fileToBase64 } from '../../utils/format';
import type { BackupItem, SystemSettings } from '../../types';

const list = ref<BackupItem[]>([]);
const settings = ref<Partial<SystemSettings>>({});
const loading = ref(true);
const creating = ref(false);
const importEl = ref<HTMLInputElement | null>(null);

// 密钥管理
const importOpen = ref(false);
const importText = ref('');
const discardData = ref(false);
const keyPath = ref('');
const keyFileEl = ref<HTMLInputElement | null>(null);
const showDiscard = ref(false);

const totalSize = computed(() => list.value.reduce((s, b) => s + (b.size || 0), 0));
async function load() {
  loading.value = true;
  try {
    const [b, s] = await Promise.all([api<BackupItem[]>('/api/admin/backups'), api<Partial<SystemSettings>>('/api/admin/settings')]);
    list.value = b; settings.value = s;
    try { const k = await getSecretKey(); keyPath.value = k.path; } catch { /* 忽略 */ }
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
async function create() {
  if (!await confirm(t('bk.create'), t('bk.createHint'), false, t('c.confirm'))) return;
  creating.value = true;
  try { await api('/api/admin/backups', { method: 'POST' }); toast(t('c.created')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
  creating.value = false;
}
async function download(b: BackupItem) {
  try { await downloadBackup(b.id, b.name); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function restore(b: BackupItem) {
  if (!await confirm(t('bk.restoreConfirm', { name: b.name }), t('bk.restoreWarning'), true, t('c.restore'))) return;
  try {
    await api(`/api/admin/backups/${b.id}/restore`, { method: 'POST' });
    toast(t('bk.relogin'), 'info');
    setTimeout(() => signOut(), 800);
  } catch (e: any) { toast(e.message, 'error'); }
}
async function remove(b: BackupItem) {
  if (!await confirm(t('c.delete') + ' · ' + b.name, t('c.cannotUndo'), true, t('c.delete'))) return;
  try { await api(`/api/admin/backups/${b.id}`, { method: 'DELETE' }); toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function importFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  if (!await confirm(t('bk.importFile'), t('bk.restoreWarning'), true, t('c.import'))) { if (importEl.value) importEl.value.value = ''; return; }
  try {
    const content = await fileToBase64(f);
    await api('/api/admin/backups/import', { method: 'POST', body: { name: f.name, content } });
    toast(t('bk.relogin'), 'info');
    setTimeout(() => signOut(), 800);
  } catch (err: any) { toast(err.message || t('c.error'), 'error'); }
  if (importEl.value) importEl.value.value = '';
}

async function exportKey() {
  try {
    const data = await getSecretKey();
    keyPath.value = data.path;
    saveBlob(new Blob([data.key], { type: 'text/plain' }), 'long-password-note-recovery-key.key');
    toast(t('bk.key.exported'), 'success');
  } catch (e: any) { toast(e.message, 'error'); }
}
function openImport() { importText.value = ''; discardData.value = false; showDiscard.value = false; importOpen.value = true; }
function pickKeyFile() { keyFileEl.value?.click(); }
async function onKeyFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  importText.value = await f.text();
  if (keyFileEl.value) keyFileEl.value.value = '';
}
async function doImport() {
  try {
    const r = await importSecretKey(importText.value.trim(), discardData.value);
    importOpen.value = false;
    if (r.changed) { toast(t('bk.key.importedRelogin'), 'info'); setTimeout(() => signOut(), 900); }
    else { toast(t('bk.key.sameKey'), 'success'); await load(); }
  } catch (e: any) {
    if (e?.status === 409) { showDiscard.value = true; toast(e.message, 'error'); }
    else toast(e.message, 'error');
  }
}

const typeLabel = (type: string) => type === 'auto' ? t('bk.auto') : type === 'import' ? t('bk.imported') : t('bk.manual');
onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('bk.title') }}</h1><p>{{ t('bk.subtitle') }}</p></div>
      <div class="page-actions">
        <button class="btn" @click="importEl?.click()"><Icon name="upload" /> {{ t('bk.importFile') }}</button>
        <input ref="importEl" type="file" accept=".aegis,.json" style="display:none" @change="importFile" />
        <button class="btn primary" :disabled="creating" @click="create"><Icon name="backup" /> {{ t('bk.create') }}</button>
      </div>
    </div>

    <div class="grid g4 overview-stats mb-16">
      <StatCard icon="backup" :label="t('ov.backups')" :value="list.length" primary :loading="loading" />
      <StatCard icon="hardDrive" tone="green" :label="t('c.size')" :value="bytes(totalSize)" :loading="loading" />
      <StatCard icon="clock" tone="blue" :label="t('c.recent')" :value="list[0] ? relativeTime(list[0].createdAt) : '—'" small-value :loading="loading" />
      <StatCard icon="repeat" tone="amber" :label="t('bk.auto')" :value="settings.backupEnabled ? (settings.backupTime || '03:00') : t('c.off')" small-value :loading="loading" />
    </div>

    <div class="grid g-2-1">
      <div class="card">
        <div class="card-head"><div><h3>{{ t('bk.list') }}</h3><p>{{ t('bk.createHint') }}</p></div><button class="btn sm" @click="load"><Icon name="refresh" /></button></div>
        <div v-if="loading" class="card-body"><div v-for="i in 4" :key="i" class="skeleton" style="height:44px;margin-bottom:9px" /></div>
        <EmptyState v-else-if="!list.length" icon="backup" :title="t('bk.empty')" :hint="t('bk.emptyHint')">
          <button class="btn primary" @click="create"><Icon name="plus" /> {{ t('bk.create') }}</button>
        </EmptyState>
        <div v-else class="card-body" style="padding-top:6px;padding-bottom:6px">
          <div v-for="b in list" :key="b.id" class="list-row">
            <div class="ledger-icon" :class="{ income: b.type === 'auto' }"><Icon :name="b.type === 'auto' ? 'repeat' : b.type === 'import' ? 'upload' : 'hardDrive'" /></div>
            <div class="lr-main">
              <div class="lr-title truncate">{{ b.name }}</div>
              <div class="lr-sub">{{ formatDate(b.createdAt, true) }} · {{ bytes(b.size) }} · {{ b.users || 0 }} {{ t('ov.users') }} <span v-if="b.exists === false" class="badge danger" style="margin-left:6px">{{ t('bk.missing') }}</span></div>
            </div>
            <span class="badge" :class="b.type === 'auto' ? 'info' : b.type === 'import' ? 'warning' : 'accent'">{{ typeLabel(b.type) }}</span>
            <button class="icon-btn sm" :title="t('c.download')" @click="download(b)"><Icon name="download" :size="15" /></button>
            <button class="icon-btn sm" :title="t('c.restore')" @click="restore(b)"><Icon name="archiveRestore" :size="15" /></button>
            <button class="icon-btn sm" style="color:var(--red)" :title="t('c.delete')" @click="remove(b)"><Icon name="trash" :size="15" /></button>
          </div>
        </div>
      </div>

      <div>
        <div class="card mb-16">
          <div class="card-head"><h3>{{ t('bk.autoConfig') }}</h3></div>
          <div class="card-body">
            <div class="kv"><span>{{ t('sy.backupEnabled') }}</span><span class="badge" :class="settings.backupEnabled ? 'success' : ''">{{ settings.backupEnabled ? t('c.enabled') : t('c.off') }}</span></div>
            <div class="kv"><span>{{ t('sy.backupTime') }}</span><b class="mono">{{ settings.backupTime || '03:00' }}</b></div>
            <div class="kv"><span>{{ t('sy.backupKeep') }}</span><b class="mono">{{ settings.backupKeep || 10 }}</b></div>
            <div class="kv"><span>{{ t('bk.lastBackup') }}</span><b class="mono">{{ settings.lastAutoBackupDate || '—' }}</b></div>
            <div class="kv"><span>{{ t('bp.title') }}</span><b class="mono">{{ (settings.backupPaths || []).filter((p: any) => p.enabled).length }}</b></div>
            <button class="btn block mt-16" @click="go('admin', 'system')"><Icon name="sliders" /> {{ t('sy.backup') }}</button>
          </div>
        </div>

        <div class="card mb-16">
          <div class="card-head"><h3><Icon name="key" :size="16" style="vertical-align:-3px;margin-right:6px" />{{ t('bk.key.title') }}</h3></div>
          <div class="card-body">
            <div class="kv"><span>{{ t('bk.key.path') }}</span><b class="mono" style="font-size:12px">{{ keyPath || '—' }}</b></div>
            <div class="callout mt-8 mb-12"><Icon name="lock" /><span>{{ t('bk.key.note') }}</span></div>
            <div class="row gap">
              <button class="btn block" @click="exportKey"><Icon name="download" /> {{ t('bk.key.export') }}</button>
              <button class="btn block" @click="openImport"><Icon name="upload" /> {{ t('bk.key.import') }}</button>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3><Icon name="info" :size="16" style="vertical-align:-3px;margin-right:6px" />{{ t('bk.tipTitle') }}</h3></div>
          <div class="card-body">
            <div class="callout"><Icon name="shieldCheck" /><span>{{ t('bk.tipBody') }}</span></div>
            <div class="callout mt-8"><Icon name="lock" /><span>{{ t('bk.escrowTip') }}</span></div>
          </div>
        </div>
      </div>
    </div>

    <Modal :open="importOpen" :title="t('bk.key.importTitle')" @close="importOpen=false">
      <div class="callout mb-12"><Icon name="alert" /><span>{{ t('bk.key.importWarning') }}</span></div>
      <p class="dim mb-8">{{ t('bk.key.importHint') }}</p>
      <textarea v-model="importText" class="input" rows="3" :placeholder="t('bk.key.pastePlaceholder')" />
      <div style="margin-top:8px">
        <button class="btn sm soft" @click="pickKeyFile">{{ t('bk.key.fromFile') }}</button>
        <input ref="keyFileEl" type="file" accept=".key,.txt,.aegiskey" style="display:none" @change="onKeyFile" />
      </div>
      <label v-if="showDiscard" style="display:flex;gap:8px;align-items:center;margin-top:10px">
        <input type="checkbox" v-model="discardData" /> <span>{{ t('bk.key.discard') }}</span>
      </label>
      <template #footer>
        <button class="btn ghost" @click="importOpen=false">{{ t('c.cancel') }}</button>
        <button class="btn primary" :disabled="!importText.trim()" @click="doImport">{{ t('c.confirm') }}</button>
      </template>
    </Modal>
  </div>
</template>
