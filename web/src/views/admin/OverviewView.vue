<script setup lang="ts">
import { ref, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import StatCard from '../../components/StatCard.vue';
import Charts from '../../components/Charts.vue';
import { api } from '../../api';
import { go, toast, confirm } from '../../state';
import { t } from '../../locales';
import { bytes, formatDate, relativeTime } from '../../utils/format';
import { actionLabel } from '../../utils/audit';
import type { AuditItem } from '../../types';

const data = ref<any>({ stats: {}, chart: [], recentAudits: [], health: {}, userGrowth: [] });
const loading = ref(true);
const distribution = ref<{ name: string; value: number; color?: string }[]>([]);

async function load() {
  loading.value = true;
  try {
    data.value = await api('/api/admin/overview');
    const s = data.value.stats;
    distribution.value = [
      { name: t('nav.vault'), value: s.vaults || 0, color: '#6366f1' },
      { name: t('nav.ledger'), value: s.ledger || 0, color: '#0ea5e9' },
      { name: t('nav.notes'), value: s.notes || 0, color: '#10b981' },
      { name: t('ov.active'), value: s.activeUsers || 0, color: '#f59e0b' }
    ];
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
async function quickBackup() {
  if (!await confirm(t('bk.create'), t('bk.createHint'), false, t('c.confirm'))) return;
  try { await api('/api/admin/backups', { method: 'POST' }); toast(t('c.created')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
function uptime(sec: number) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}
onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('ov.title') }}</h1><p>{{ t('ov.subtitle') }} · {{ formatDate(new Date().toISOString(), true) }}</p></div>
      <div class="page-actions"><button class="btn" @click="load"><Icon name="refresh" /> {{ t('c.refresh') }}</button><button class="btn primary" @click="quickBackup"><Icon name="backup" /> {{ t('ov.createBackup') }}</button></div>
    </div>

    <div class="grid g4 overview-stats">
      <StatCard icon="users" :label="t('ov.users')" :value="data.stats?.users || 0" :hint="`${data.stats?.activeUsers || 0} ${t('ov.active')}`" :loading="loading" />
      <StatCard icon="key" tone="blue" :label="t('ov.credentials')" :value="data.stats?.vaults || 0" :loading="loading" />
      <StatCard icon="wallet" tone="green" :label="t('ov.records')" :value="data.stats?.ledger || 0" :hint="`${data.stats?.notes || 0} ${t('ov.notes')}`" :loading="loading" />
      <StatCard icon="activity" tone="amber" :label="t('ov.auditsToday')" :value="data.stats?.auditsToday || 0" :hint="`${data.stats?.online || 0} ${t('ov.online')}`" :loading="loading" />
    </div>

    <div class="grid g-2-1 mt-16">
      <div class="card">
        <div class="card-head"><div><h3>{{ t('ov.activityChart') }}</h3><p>{{ t('ov.subtitle') }}</p></div><span class="badge success"><Icon name="activity" :size="12" /> LIVE</span></div>
        <div class="card-body">
          <Charts kind="line" unit="" :data="(data.chart || []).map((x: any) => ({ date: x.date, value: x.value }))" />
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3>{{ t('ov.health') }}</h3><span class="badge success">{{ t('ov.healthy') }}</span></div>
        <div class="card-body">
          <div class="kv"><span>{{ t('ov.uptime') }}</span><b class="mono">{{ uptime(data.health?.uptime || 0) }}</b></div>
          <div class="kv"><span>Node.js</span><b class="mono">{{ data.health?.node }}</b></div>
          <div class="kv"><span>Platform</span><b class="mono">{{ data.health?.platform }} / {{ data.health?.arch }}</b></div>
          <div class="kv"><span>{{ t('ov.memory') }}</span><b class="mono">{{ data.health?.memory }} MB</b></div>
          <div class="kv"><span>{{ t('ov.dataSize') }}</span><b class="mono">{{ bytes(data.health?.dbSize || data.stats?.dbSize || 0) }}</b></div>
          <div class="kv"><span>{{ t('ov.backups') }}</span><b class="mono">{{ data.stats?.backups || 0 }}</b></div>
          <div class="divider" />
          <div class="section-title mt-0">{{ t('ov.quick') }}</div>
          <div class="quick-grid">
            <button class="quick-btn" @click="go('admin', 'users')"><Icon name="userPlus" /><span>{{ t('ov.addUser') }}</span></button>
            <button class="quick-btn" @click="go('admin', 'audit')"><Icon name="audit" /><span>{{ t('ov.viewAudit') }}</span></button>
            <button class="quick-btn" @click="quickBackup"><Icon name="backup" /><span>{{ t('ov.createBackup') }}</span></button>
            <button class="quick-btn" @click="go('admin', 'system')"><Icon name="sliders" /><span>{{ t('nav.system') }}</span></button>
          </div>
        </div>
      </div>
    </div>

    <div class="grid g-2-1 mt-16">
      <div class="card">
        <div class="card-head"><div><h3>{{ t('ov.recentOps') }}</h3></div><button class="btn sm ghost" @click="go('admin', 'audit')">{{ t('home.viewAll') }} <Icon name="arrowRight" :size="14" /></button></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>{{ t('c.user') }}</th><th>{{ t('au.action') }}</th><th>{{ t('au.resource') }}</th><th>{{ t('c.result') }}</th><th>{{ t('c.time') }}</th></tr></thead>
            <tbody>
              <tr v-for="a in (data.recentAudits as AuditItem[])" :key="a.id">
                <td class="cell-strong">{{ a.username }}</td>
                <td><span class="tag accent">{{ actionLabel(a.action) }}</span></td>
                <td><span class="tag">{{ a.resource }}</span></td>
                <td><span class="badge" :class="a.result === 'success' ? 'success' : 'danger'">{{ a.result === 'success' ? t('c.success') : t('c.failed') }}</span></td>
                <td class="dim nowrap">{{ relativeTime(a.createdAt) }}</td>
              </tr>
              <tr v-if="!data.recentAudits?.length"><td colspan="5"><div class="empty" style="padding:26px">{{ t('c.empty') }}</div></td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3>{{ t('ov.distribution') }}</h3></div>
        <div class="card-body"><Charts kind="bar" :data="distribution" /></div>
      </div>
    </div>
  </div>
</template>
