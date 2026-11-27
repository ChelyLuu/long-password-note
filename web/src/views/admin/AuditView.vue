<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import StatCard from '../../components/StatCard.vue';
import Modal from '../../components/Modal.vue';
import EmptyState from '../../components/EmptyState.vue';
import SelectMenu from '../../components/SelectMenu.vue';
import DatePicker from '../../components/DatePicker.vue';
import { api } from '../../api';
import { confirm, toast, go } from '../../state';
import { t } from '../../locales';
import { formatDate, toCSV, downloadText, daysAgo, today } from '../../utils/format';
import { actionLabel } from '../../utils/audit';
import type { AuditItem } from '../../types';

const rows = ref<AuditItem[]>([]);
const actions = ref<string[]>([]);
const loading = ref(true);
const detail = ref<AuditItem | null>(null);
const clearOpen = ref(false);
const keepDays = ref(90);
const filters = reactive({ q: '', result: '', action: '', from: '', to: '' });

async function load() {
  loading.value = true;
  try {
    const qs = new URLSearchParams({ limit: '500' });
    if (filters.q) qs.set('q', filters.q);
    if (filters.result) qs.set('result', filters.result);
    if (filters.action) qs.set('action', filters.action);
    if (filters.from) qs.set('from', filters.from);
    if (filters.to) qs.set('to', filters.to);
    rows.value = await api<AuditItem[]>(`/api/admin/audit?${qs}`);
    if (!actions.value.length) {
      const all = await api<AuditItem[]>('/api/admin/audit?limit=1000');
      actions.value = [...new Set(all.map((a) => a.action))].sort();
    }
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
function reset() { Object.assign(filters, { q: '', result: '', action: '', from: '', to: '' }); load(); }
function exportCsv() {
  const list = rows.value.map((a) => [a.createdAt, a.username, actionLabel(a.action), a.action, a.resource, a.result, a.ip, a.ua, a.detail]);
  downloadText(toCSV(['Time', 'User', 'Action', 'ActionCode', 'Resource', 'Result', 'IP', 'UserAgent', 'Detail'], list), `long-password-note-audit-${today()}.csv`);
  toast(t('c.export') + ' ✓');
}
async function clearLogs() {
  if (!await confirm(t('au.clear'), t('au.clearHint'), true, t('c.confirm'))) return;
  try { await api('/api/admin/audit/clear', { method: 'POST', body: { days: keepDays.value } }); clearOpen.value = false; toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
const successCount = computed(() => rows.value.filter((r) => r.result === 'success').length);
const actionOptions = computed(() => [
  { value: '', label: t('au.allActions'), icon: 'filter' },
  ...actions.value.map((action) => ({ value: action, label: actionLabel(action) }))
]);
const resultOptions = computed(() => [
  { value: '', label: t('au.allResults'), icon: 'filter' },
  { value: 'success', label: t('c.success'), icon: 'checkCircle' },
  { value: 'failed', label: t('c.failed'), icon: 'xCircle' }
]);
onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('au.title') }}</h1><p>{{ t('au.subtitle') }}</p></div>
      <div class="page-actions">
        <button class="btn" @click="exportCsv"><Icon name="download" /> {{ t('au.export') }}</button>
        <button class="btn danger" @click="clearOpen = true"><Icon name="trash" /> {{ t('au.clear') }}</button>
        <button class="btn primary" @click="load"><Icon name="refresh" /> {{ t('c.refresh') }}</button>
      </div>
    </div>

    <div class="grid g4 overview-stats mb-16">
      <StatCard icon="audit" :label="t('au.title')" :value="rows.length" primary :loading="loading" />
      <StatCard icon="checkCircle" tone="green" :label="t('c.success')" :value="successCount" :loading="loading" />
      <StatCard icon="xCircle" tone="red" :label="t('c.failed')" :value="rows.length - successCount" :loading="loading" />
      <StatCard icon="users" tone="blue" :label="t('ov.active')" :value="new Set(rows.map(r => r.username)).size" :loading="loading" />
    </div>

    <div class="toolbar">
      <div class="input-icon"><Icon name="search" /><input v-model="filters.q" class="input" :placeholder="t('c.keyword')" @keydown.enter="load" /></div>
      <SelectMenu v-model="filters.action" :options="actionOptions" icon="filter" style="width:auto;min-width:150px" :aria-label="t('au.allActions')" @change="load" />
      <SelectMenu v-model="filters.result" :options="resultOptions" icon="filter" style="width:auto;min-width:120px" :aria-label="t('au.allResults')" @change="load" />
      <DatePicker v-model="filters.from" size="sm" clearable :placeholder="t('c.date')" style="width:auto;min-width:148px" @change="load" />
      <span class="dim">—</span>
      <DatePicker v-model="filters.to" size="sm" clearable :placeholder="t('c.date')" style="width:auto;min-width:148px" @change="load" />
      <button class="btn sm" @click="reset"><Icon name="rotate" /> {{ t('c.reset') }}</button>
      <div class="spacer" />
      <button class="btn sm ghost" @click="filters.from = daysAgo(7); filters.to = today(); load()">{{ t('c.recent') }} 7d</button>
    </div>

    <div class="card table-wrap">
      <div v-if="loading" class="card-body"><div v-for="i in 8" :key="i" class="skeleton" style="height:38px;margin-bottom:8px" /></div>
      <EmptyState v-else-if="!rows.length" icon="audit" :title="t('au.noResults')" :hint="t('c.emptyHint')" />
      <div v-else class="table-scroll">
        <table class="table">
          <thead><tr><th>{{ t('c.time') }}</th><th>{{ t('c.user') }}</th><th>{{ t('au.action') }}</th><th>{{ t('au.resource') }}</th><th>{{ t('c.ip') }}</th><th>{{ t('c.result') }}</th><th></th></tr></thead>
          <tbody>
            <tr v-for="a in rows" :key="a.id">
              <td class="mono nowrap dim">{{ formatDate(a.createdAt, true) }}</td>
              <td class="cell-strong">{{ a.username }}</td>
              <td><span class="tag accent">{{ actionLabel(a.action) }}</span></td>
              <td>{{ a.resource }}</td>
              <td class="mono muted">{{ a.ip }}</td>
              <td><span class="badge" :class="a.result === 'success' ? 'success' : 'danger'">{{ a.result === 'success' ? t('c.success') : t('c.failed') }}</span></td>
              <td><button class="icon-btn sm" @click="detail = a"><Icon name="eye" :size="15" /></button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="callout mt-16"><Icon name="info" /><span>{{ t('au.retention') }} <button class="btn sm ghost" style="padding:0 6px;height:auto" @click="go('admin', 'system')">{{ t('nav.system') }} →</button></span></div>

    <Modal :open="!!detail" :title="t('au.details')" @close="detail = null">
      <div v-if="detail">
        <div class="kv"><span>{{ t('c.time') }}</span><b class="mono">{{ formatDate(detail.createdAt, true) }}</b></div>
        <div class="kv"><span>{{ t('c.user') }}</span><b>{{ detail.username }}</b></div>
        <div class="kv"><span>{{ t('au.action') }}</span><b>{{ actionLabel(detail.action) }}</b></div>
        <div class="kv"><span>{{ t('au.actionCode') }}</span><b class="mono dim fs-12">{{ detail.action }}</b></div>
        <div class="kv"><span>{{ t('au.resource') }}</span><b>{{ detail.resource }}</b></div>
        <div class="kv"><span>{{ t('c.ip') }}</span><b class="mono">{{ detail.ip }}</b></div>
        <div class="kv"><span>{{ t('c.device') }}</span><b class="fs-12">{{ detail.ua }}</b></div>
        <div class="kv"><span>{{ t('c.result') }}</span><b :style="{ color: detail.result === 'success' ? 'var(--green)' : 'var(--red)' }">{{ detail.result === 'success' ? t('c.success') : t('c.failed') }}</b></div>
        <div class="kv"><span>{{ t('c.detail') }}</span><b class="fs-12">{{ detail.detail }}</b></div>
      </div>
      <template #footer><button class="btn primary" @click="detail = null">{{ t('c.close') }}</button></template>
    </Modal>

    <Modal :open="clearOpen" :title="t('au.clear')" :subtitle="t('au.clearHint')" width="narrow" @close="clearOpen = false">
      <div class="callout danger"><Icon name="alert" /><span>{{ t('c.cannotUndo') }}</span></div>
      <div class="field mt-16"><label class="field-label">{{ t('au.keepDays') }}</label><input v-model.number="keepDays" class="input" type="number" min="0" max="3650" /></div>
      <template #footer><button class="btn" @click="clearOpen = false">{{ t('c.cancel') }}</button><button class="btn danger-solid" @click="clearLogs">{{ t('c.confirm') }}</button></template>
    </Modal>
  </div>
</template>
