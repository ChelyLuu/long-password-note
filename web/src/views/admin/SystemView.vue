<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import SelectMenu from '../../components/SelectMenu.vue';
import TimePicker from '../../components/TimePicker.vue';
import { ACCENTS, session, confirm, toast, refreshMeta } from '../../state';
import { LOCALE_META, t } from '../../locales';
import { api } from '../../api';
import type { BackupDiscovery, BackupPath, BackupPathCandidate, BackupRedundancyStatus, EscrowRepairResult, EscrowStatus, SystemSettings } from '../../types';

const form = reactive<Partial<SystemSettings>>({});
const saving = ref(false);
const loading = ref(true);
const original = ref('');
const clientUA = navigator.userAgent.slice(0, 42) + '…';
const escrowStatus = ref<EscrowStatus | null>(null);
const escrowSaving = ref(false);
const escrowRepairing = ref(false);
const langOptions = computed(() => Object.entries(LOCALE_META)
  .map(([value, meta]) => ({ value, label: meta.name, description: meta.short })));

async function load() {
  loading.value = true;
  try {
    const s = await api<SystemSettings>('/api/admin/settings');
    Object.assign(form, s);
    original.value = JSON.stringify(s);
    await Promise.all([refreshBackup(), refreshEscrow()]);
  } catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
async function save() {
  saving.value = true;
  try {
    const body: Record<string, unknown> = { ...form };
    delete body.backupPaths;
    const s = await api<SystemSettings>('/api/admin/settings', { method: 'PUT', body });
    Object.assign(form, s);
    if (session.settings) Object.assign(session.settings, s);
    await Promise.all([refreshBackup(), refreshEscrow()]);
    await refreshMeta(true);
    toast(t('c.saved'));
  } catch (e: any) { toast(e.message, 'error'); }
  saving.value = false;
}
async function saveRegistration(value: boolean) {
  form.allowRegistration = value;
  try {
    const s = await api<SystemSettings>('/api/admin/settings', { method: 'PUT', body: { allowRegistration: value } });
    Object.assign(form, s);
    if (session.settings) Object.assign(session.settings, s);
    await refreshBackup();
    await refreshMeta(true);
    toast(t('c.saved'));
  } catch (e: any) {
    form.allowRegistration = !value;
    toast(e.message, 'error');
  }
}
async function refreshEscrow() {
  try { escrowStatus.value = await api<EscrowStatus>('/api/admin/escrow'); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function toggleEscrow() {
  const value = !form.escrowEnabled;
  if (!value && !await confirm(t('sy.escrowDisableTitle'), t('sy.escrowDisableConfirm'), true, t('sy.escrowDisableConfirmButton'))) return;
  const previous = form.escrowEnabled;
  form.escrowEnabled = value;
  escrowSaving.value = true;
  try {
    await api<SystemSettings>('/api/admin/settings', { method: 'PUT', body: { escrowEnabled: value } });
    if (session.settings) session.settings.escrowEnabled = value;
    await refreshMeta(true);
    await refreshEscrow();
    toast(t('c.saved'));
  } catch (e: any) {
    form.escrowEnabled = previous;
    toast(e.message, 'error');
  }
  escrowSaving.value = false;
}
async function repairEscrow() {
  escrowRepairing.value = true;
  try {
    const result = await api<EscrowRepairResult>('/api/admin/escrow/repair', { method: 'POST' });
    escrowStatus.value = result.status;
    if (session.user) session.user.keyEscrowed = true;
    toast(t(result.repaired ? 'sy.escrowRepairDone' : 'sy.escrowRepairNone', { n: result.repaired }));
  } catch (e: any) { toast(e.message, 'error'); }
  escrowRepairing.value = false;
}
async function resetDemo() {
  if (!await confirm(t('sy.resetDemo'), t('sy.resetDemoHint'), true, t('c.confirm'))) return;
  try { await api('/api/admin/maintenance/reset-demo', { method: 'POST' }); toast(t('c.deleted')); }
  catch (e: any) { toast(e.message, 'error'); }
}
const isTauri = typeof window !== 'undefined' && (('__TAURI_INTERNALS__' in window) || '__TAURI__' in window);
const newPath = ref('');
const candidates = ref<BackupPathCandidate[]>([]);
const redundancy = ref<BackupRedundancyStatus | null>(null);
const restricted = ref(false);
const showPicker = ref(false);
const showManual = ref(false);
const candidateLoading = ref(false);
const adding = ref('');

function formatBytes(n: number) {
  if (!n || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}
const levelClass = computed(() => {
  const lv = redundancy.value?.level;
  return lv === 'redundant' ? 'ok' : lv === 'unavailable' ? 'danger' : '';
});
const levelIcon = computed(() => redundancy.value?.level === 'redundant' ? 'shieldCheck' : 'alert');

async function refreshBackup(refresh = false) {
  try {
    const [paths, disc] = await Promise.all([
      api<BackupPath[]>('/api/admin/backup-paths'),
      api<BackupDiscovery>(`/api/admin/backup-candidates${refresh ? '?refresh=1' : ''}`)
    ]);
    form.backupPaths = paths;
    candidates.value = disc.candidates || [];
    redundancy.value = disc.status || null;
    restricted.value = !!disc.restricted;
  } catch (e: any) { toast(e.message, 'error'); }
}
async function reloadCandidates() {
  candidateLoading.value = true;
  await refreshBackup(true);
  candidateLoading.value = false;
}
async function openPicker() {
  showPicker.value = !showPicker.value;
  if (showPicker.value) await reloadCandidates();
}
async function addCandidate(c: BackupPathCandidate) {
  if (c.added || !c.writable || adding.value) return;
  adding.value = c.path;
  try {
    await api('/api/admin/backup-paths', { method: 'POST', body: { path: c.path } });
    toast(t('c.saved'));
    await refreshBackup();
  } catch (e: any) { toast(e.message, 'error'); }
  adding.value = '';
}
async function addPath() {
  const p = newPath.value.trim();
  if (!p) return;
  try {
    await api('/api/admin/backup-paths', { method: 'POST', body: { path: p } });
    toast(t('c.saved'));
    newPath.value = '';
    await refreshBackup();
  } catch (e: any) { toast(e.message, 'error'); }
}
async function removePath(id: string) {
  if (!await confirm(t('c.delete'), t('c.cannotUndo'), true, t('c.delete'))) return;
  try { await api(`/api/admin/backup-paths/${id}`, { method: 'DELETE' }); toast(t('c.deleted')); await refreshBackup(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function togglePath(item: { id: string; enabled: boolean }) {
  try { await api(`/api/admin/backup-paths/${item.id}`, { method: 'PUT', body: { enabled: !item.enabled } }); await refreshBackup(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function browsePath() {
  try {
    const mod = await import('@tauri-apps/plugin-dialog');
    const selected = await (mod as any).open({ directory: true, multiple: false });
    if (selected && typeof selected === 'string') newPath.value = selected;
  } catch { toast(t('bp.tauriHint'), 'error'); }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('sy.title') }}</h1><p>{{ t('sy.subtitle') }}</p></div>
      <div class="page-actions">
        <button class="btn" @click="load"><Icon name="rotate" /> {{ t('c.reset') }}</button>
        <button class="btn primary" :disabled="saving" @click="save"><Icon name="save" /> {{ t('c.save') }}</button>
      </div>
    </div>

    <div v-if="loading" class="grid g2"><div v-for="i in 4" :key="i" class="card" style="height:260px;padding:20px"><div class="skeleton" style="width:40%;height:16px" /><div v-for="k in 4" :key="k" class="skeleton mt-16" style="width:100%;height:34px" /></div></div>

    <div v-else class="grid g2">
      <div>
        <div class="card mb-16">
          <div class="card-head"><h3><Icon name="globe" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('sy.general') }}</h3></div>
          <div class="card-body">
            <div class="col">
              <div class="field"><label class="field-label">{{ t('sy.siteName') }}</label><input v-model="form.siteName" class="input" /></div>
              <div class="field"><label class="field-label">{{ t('sy.siteHeadline') }}</label><input v-model="form.siteHeadline" class="input" /><span class="field-hint">{{ t('sy.siteHeadlineHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.siteSubtitle') }}</label><textarea v-model="form.siteSubtitle" class="input" rows="3"></textarea><span class="field-hint">{{ t('sy.siteSubtitleHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.defaultLang') }}</label>
                <SelectMenu :model-value="form.defaultLang || ''" :options="langOptions" icon="languages" :aria-label="t('sy.defaultLang')" @update:model-value="form.defaultLang = $event" />
              </div>
              <div class="field"><label class="field-label">{{ t('sy.defaultTheme') }}</label>
                <div class="segmented" style="width:100%"><button v-for="k in (['light', 'dark', 'system'] as const)" :key="k" style="flex:1;justify-content:center" :class="{ active: form.defaultTheme === k }" @click="form.defaultTheme = k">{{ t('c.' + k) }}</button></div>
              </div>
              <div class="field"><label class="field-label">{{ t('sy.defaultAccent') }}</label>
                <div class="row wrap" style="gap:8px"><button v-for="a in ACCENTS" :key="a.value" class="color-dot" :class="{ active: form.defaultAccent === a.value }" :style="{ background: a.value, width: '26px', height: '26px', borderRadius: '8px' }" @click="form.defaultAccent = a.value" /></div>
              </div>
              <label class="switch-row"><div><div class="sw-label">{{ t('sy.registration') }}</div><div class="sw-hint">{{ t('sy.registrationHint') }}</div></div><span class="switch"><input :checked="!!form.allowRegistration" type="checkbox" @change="saveRegistration(($event.target as HTMLInputElement).checked)" /><span class="track" /></span></label>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3><Icon name="backup" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('sy.backup') }}</h3></div>
          <div class="card-body">
            <label class="switch-row"><div><div class="sw-label">{{ t('sy.backupEnabled') }}</div><div class="sw-hint">{{ t('bk.autoConfig') }}</div></div><span class="switch"><input v-model="form.backupEnabled" type="checkbox" /><span class="track" /></span></label>
            <div class="form-grid mt-16">
              <div class="field"><label class="field-label">{{ t('sy.backupTime') }}</label><TimePicker v-model="form.backupTime" placeholder="03:00" /></div>
              <div class="field"><label class="field-label">{{ t('sy.backupKeep') }}</label><input v-model.number="form.backupKeep" class="input" type="number" min="1" max="100" /></div>
            </div>
            <div class="mt-16">
              <div class="bp-head"><Icon name="server" :size="15" /> {{ t('bp.title') }}</div>
              <p class="bp-sub">{{ t('bp.subtitle') }}</p>

              <div v-if="redundancy" class="callout bp-status" :class="levelClass">
                <Icon :name="levelIcon" />
                <span>
                  <b>{{ t('bp.level.' + redundancy.level) }}</b> · {{ redundancy.message }}
                  <span class="bp-stats">
                    <span class="chip">{{ t('bp.writable') }} {{ redundancy.writableTargets }}</span>
                    <span class="chip">{{ t('bp.devices') }} {{ redundancy.devices }}</span>
                    <span v-if="redundancy.readOnlyTargets" class="chip">{{ t('bp.readOnly') }} {{ redundancy.readOnlyTargets }}</span>
                  </span>
                </span>
              </div>

              <div class="bp-list">
                <div v-for="p in (form.backupPaths || [])" :key="p.id" class="bp-row" :class="{ off: !p.enabled }">
                  <div class="bp-main">
                    <div class="bp-path-full" :title="p.path">{{ p.path }}</div>
                    <div class="bp-meta">
                      <span class="bp-state" :class="p.writable === false ? 'bad' : 'good'"><i />{{ p.writable === false ? t('bp.notWritable') : t('bp.writable') }}</span>
                      <span v-if="p.device && p.device !== 'unknown'" class="bp-meta-item">dev {{ p.device }}</span>
                      <span v-if="p.freeBytes" class="bp-meta-item">{{ formatBytes(p.freeBytes) }} {{ t('bp.free') }}</span>
                      <span v-if="p.error" class="bp-meta-item error">{{ p.error }}</span>
                    </div>
                  </div>
                  <div class="bp-actions">
                    <template v-if="p.removable">
                      <button class="icon-btn sm" :title="p.enabled ? t('bp.enabled') : t('bp.add')" @click="togglePath(p)"><Icon :name="p.enabled ? 'eye' : 'eyeOff'" :size="15" /></button>
                      <button class="icon-btn sm" :title="t('bp.delete')" @click="removePath(p.id)"><Icon name="trash" :size="15" /></button>
                    </template>
                    <span v-else class="bp-locked" :title="`${t('bp.default')} · ${t('bp.defaultNote')}`"><Icon name="lock" :size="12" />{{ t('bp.locked') }}</span>
                  </div>
                </div>
              </div>

              <div class="bp-add mt-12">
                <button class="btn primary" @click="openPicker"><Icon name="folder" :size="15" /> {{ t('bp.pick') }}</button>
                <button class="btn" @click="showManual = !showManual"><Icon name="plus" :size="15" /> {{ t('bp.manual') }}</button>
                <span v-if="restricted" class="badge info">{{ t('bp.restricted') }}</span>
              </div>

              <div v-if="showPicker" class="bp-picker mt-12">
                <div class="bp-picker-head">
                  <div><b>{{ t('bp.pickTitle') }}</b><p class="bp-sub">{{ t('bp.pickHint') }}</p></div>
                  <button class="btn sm" :disabled="candidateLoading" @click="reloadCandidates"><Icon name="rotate" :size="14" /> {{ t('bp.refresh') }}</button>
                </div>
                <div v-if="candidateLoading" class="bp-empty">…</div>
                <div v-else-if="!candidates.length" class="callout"><Icon name="info" /><span>{{ t('bp.empty') }}</span></div>
                <div v-else class="bp-cand-list">
                  <div v-for="c in candidates" :key="c.id" class="bp-cand" :class="{ added: c.added }">
                    <div class="bp-main">
                      <div class="bp-path truncate">{{ c.path }}</div>
                      <div class="bp-tags">
                        <span class="badge info">{{ t('bp.source.' + c.source) }}</span>
                        <span v-if="!c.exists" class="badge warning">{{ t('bp.missing') }}</span>
                        <span v-else class="badge" :class="c.writable ? 'success' : 'danger'">{{ c.writable ? t('bp.writable') : t('bp.notWritable') }}</span>
                        <span v-if="c.device && c.device !== 'unknown'" class="badge">dev {{ c.device }}</span>
                        <span v-if="c.freeBytes" class="badge">{{ formatBytes(c.freeBytes) }} {{ t('bp.free') }}</span>
                        <span v-if="c.error" class="badge warning">{{ c.error }}</span>
                      </div>
                    </div>
                    <button class="btn sm" :disabled="c.added || !c.writable || !!adding" @click="addCandidate(c)">
                      {{ c.added ? t('bp.added') : (adding === c.path ? '…' : t('bp.add')) }}
                    </button>
                  </div>
                </div>
              </div>

              <div v-if="showManual" class="bp-add mt-8">
                <input v-model="newPath" class="input" :placeholder="t('bp.placeholder')" />
                <button v-if="isTauri" class="btn" @click="browsePath"><Icon name="folder" :size="15" /> {{ t('bp.browse') }}</button>
                <button class="btn primary" :disabled="!newPath.trim()" @click="addPath"><Icon name="plus" :size="15" /> {{ t('bp.add') }}</button>
              </div>
            </div>
            <div class="callout bp-hints mt-16">
              <Icon name="info" />
              <ul>
                <li>{{ t('bp.addHint') }}</li>
                <li>{{ t('bp.tauriHint') }}</li>
                <li>{{ t('sy.restartHint') }}</li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      <div>
        <div class="card mb-16">
          <div class="card-head"><h3><Icon name="shieldCheck" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('sy.security') }}</h3></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="field"><label class="field-label">{{ t('sy.sessionTimeout') }}</label><input v-model.number="form.sessionMinutes" class="input" type="number" min="5" max="10080" /><span class="field-hint">{{ t('sy.sessionHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.minLength') }}</label><input v-model.number="form.minPasswordLength" class="input" type="number" min="4" max="64" /></div>
              <div class="field"><label class="field-label">{{ t('sy.auditRetention') }}</label><input v-model.number="form.auditRetentionDays" class="input" type="number" min="1" max="3650" /><span class="field-hint">{{ t('sy.auditHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.pwdExpire') }}</label><input v-model.number="form.passwordExpireDays" class="input" type="number" min="0" max="3650" /><span class="field-hint">{{ t('sy.pwdExpireHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.pwdHistory') }}</label><input v-model.number="form.passwordHistoryCount" class="input" type="number" min="0" max="50" /><span class="field-hint">{{ t('sy.pwdHistoryHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.maxSessions') }}</label><input v-model.number="form.maxConcurrentSessions" class="input" type="number" min="0" max="50" /><span class="field-hint">{{ t('sy.maxSessionsHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.captchaThreshold') }}</label><input v-model.number="form.loginFailCaptchaThreshold" class="input" type="number" min="1" max="50" /><span class="field-hint">{{ t('sy.captchaHint') }}</span></div>
              <div class="field"><label class="field-label">{{ t('sy.alertThreshold') }}</label><input v-model.number="form.loginAlertThreshold" class="input" type="number" min="1" max="200" /><span class="field-hint">{{ t('sy.alertThresholdHint') }}</span></div>
              <div class="field full"><label class="field-label">{{ t('sy.ipAllowlist') }}</label><textarea v-model="form.ipAllowlist" class="input" rows="2" :placeholder="t('sy.ipAllowlistHint')"></textarea></div>
            </div>
            <label class="switch-row mt-8"><div><div class="sw-label">{{ t('sy.strongPwd') }}</div><div class="sw-hint">{{ t('sy.policyHint') }}</div></div><span class="switch"><input v-model="form.requireStrongPassword" type="checkbox" /><span class="track" /></span></label>
            <label class="switch-row"><div><div class="sw-label">{{ t('sy.escrow') }}</div><div class="sw-hint">{{ t('sy.escrowHint') }}</div></div><span class="switch"><input :checked="!!form.escrowEnabled" :disabled="escrowSaving" type="checkbox" @click.prevent="toggleEscrow" /><span class="track" /></span></label>
            <div v-if="escrowStatus" class="callout mt-8" style="flex-wrap:wrap">
              <Icon name="info" />
              <span>{{ t('sy.escrowStatus', { managed: escrowStatus.managed, unmanaged: escrowStatus.unmanaged }) }}<template v-if="escrowStatus.unmanaged"> · {{ t('sy.escrowRepairHint', { n: escrowStatus.onlineRecoverable }) }}</template></span>
              <button v-if="escrowStatus.unmanaged" class="btn sm" style="margin-left:auto" :disabled="escrowRepairing || !form.escrowEnabled || !escrowStatus.onlineRecoverable" @click="repairEscrow"><Icon name="shieldCheck" /> {{ escrowRepairing ? t('c.loading') : t('sy.escrowRepair') }}</button>
            </div>
            <div v-if="escrowStatus?.unmanaged" class="field-hint mt-8">{{ t('sy.escrowOfflineHint') }}</div>
            <label class="switch-row"><div><div class="sw-label">{{ t('sy.maintenance') }}</div><div class="sw-hint">{{ t('sy.maintenanceHint') }}</div></div><span class="switch"><input v-model="form.maintenance" type="checkbox" /><span class="track" /></span></label>
            <label class="switch-row"><div><div class="sw-label">{{ t('sy.mfaRequired') }}</div><div class="sw-hint">{{ t('sy.mfaRequiredHint') }}</div></div><span class="switch"><input v-model="form.mfaRequired" type="checkbox" /><span class="track" /></span></label>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3 style="color:var(--red)"><Icon name="alert" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('c.danger') }}</h3></div>
          <div class="card-body">
            <div class="switch-row" style="border:0"><div><div class="sw-label">{{ t('sy.resetDemo') }}</div><div class="sw-hint">{{ t('sy.resetDemoHint') }}</div></div><button class="btn danger" @click="resetDemo"><Icon name="trash" /> {{ t('c.reset') }}</button></div>
            <div class="callout danger mt-8"><Icon name="alert" /><span>{{ t('c.cannotUndo') }} · {{ t('bk.tipTitle') }}</span></div>
          </div>
        </div>

        <div class="card mt-16">
          <div class="card-head"><h3><Icon name="server" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('ov.health') }}</h3></div>
          <div class="card-body">
            <div class="kv"><span>Client {{ t('app.version') }}</span><b class="mono">{{ session.meta?.version }}</b></div>
            <div class="kv"><span>Server {{ t('app.version') }}</span><b class="mono">{{ session.meta?.serverVersion || '—' }}</b></div>
            <div class="kv"><span>Client</span><b class="mono">{{ clientUA }}</b></div>
            <div class="kv"><span>{{ t('sy.policyHint') }}</span></div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bp-head { font-weight: 600; display: flex; align-items: center; gap: 7px; margin-bottom: 2px; }
.bp-sub { margin: 6px 0 10px; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.bp-list { display: flex; flex-direction: column; gap: 8px; }
.bp-row { display: flex; align-items: flex-start; gap: 10px; padding: 11px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); }
.bp-row.off { opacity: .58; }
.bp-main { flex: 1; min-width: 0; }
.bp-path { font-family: var(--mono, monospace); font-size: 12.5px; word-break: break-all; }
.bp-tags { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
.bp-actions { display: flex; gap: 4px; align-items: center; flex: none; padding-top: 2px; }
.bp-path-full { font-family: var(--mono, monospace); font-size: 12.5px; line-height: 1.5; word-break: break-all; color: var(--text); }
.bp-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 0; margin-top: 6px; font-size: 11px; color: var(--text-2); }
.bp-meta > * + *::before { content: '·'; margin: 0 7px; color: var(--muted); }
.bp-state { display: inline-flex; align-items: center; gap: 5px; font-weight: 650; }
.bp-state i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.bp-state.good { color: rgb(var(--green-rgb)); }
.bp-state.bad { color: rgb(var(--red-rgb)); }
.bp-meta-item { display: inline-flex; align-items: center; }
.bp-meta-item.error { color: rgb(var(--red-rgb)); }
.bp-locked { display: inline-flex; align-items: center; gap: 5px; padding: 5px 9px; border-radius: 8px; background: var(--surface-3); color: var(--text-2); font-size: 10.5px; white-space: nowrap; }
.bp-add { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.bp-add .input { flex: 1; min-width: 180px; }
.bp-status { margin-bottom: 12px; align-items: flex-start; }
.bp-status.ok { background: rgb(var(--green-rgb) / .08); border-color: rgb(var(--green-rgb) / .2); }
.bp-status.ok svg { color: var(--green); }
.bp-stats { display: inline-flex; gap: 6px; margin-left: 8px; flex-wrap: wrap; vertical-align: middle; }
.bp-stats .chip { height: 21px; font-size: 11px; }
.bp-picker { border: 1px solid var(--border); border-radius: 12px; padding: 12px; background: var(--surface-2); }
.bp-picker-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
.bp-picker-head .bp-sub { margin: 4px 0 0; }
.bp-cand-list { display: flex; flex-direction: column; gap: 7px; max-height: 300px; overflow: auto; }
.bp-cand { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
.bp-cand.added { opacity: .55; }
.bp-empty { padding: 16px; text-align: center; color: var(--muted); font-size: 12.5px; }
.bp-hints { align-items: flex-start; }
.bp-hints ul { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 5px; }
</style>
