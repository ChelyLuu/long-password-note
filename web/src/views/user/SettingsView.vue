<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import SelectMenu from '../../components/SelectMenu.vue';
import LabelTagList from '../../components/LabelTagList.vue';
import Modal from '../../components/Modal.vue';
import { ACCENTS, ui, session, setTheme, setAccent, setLang, setDensity, setGlass, updatePrefs, refreshUser, refreshMeta, resetForServerChange, toast } from '../../state';
import { LOCALE_META, t, locale } from '../../locales';
import { api, getServerUrl, setServerUrl, saveBlob, isServerPinned, normalizeServerUrl } from '../../api';
import { fileToBase64 } from '../../utils/format';
import { bioStatus, enrollBio, revokeBio, isBioSupported, isHarmonyBio, bioErrorText, listBioBindings, forgetBioBinding } from '../../desktopBio';
import type { LabelItem, SelectOption } from '../../types';

// 当前版本的发行元数据（由构建期注入；带兜底）
const releaseChangelog = __LPN_CHANGELOG__ || '';
const releaseUpdatedAt = __LPN_UPDATED_AT__ || '';
const PREVIEW_LIMIT = 5;
const changelogItems = computed<string[]>(() =>
  releaseChangelog.split(/(?:；|。)/).map((s) => s.trim()).filter(Boolean)
);
const previewItems = computed(() => changelogItems.value.slice(0, PREVIEW_LIMIT));
const updatedAtText = computed(() => {
  if (!releaseUpdatedAt) return '';
  const d = new Date(releaseUpdatedAt);
  if (Number.isNaN(d.getTime())) return releaseUpdatedAt;
  return d.toLocaleString(locale.value, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
});
const showReleaseModal = ref(false);

const server = ref(getServerUrl());
// 飞牛网关托管的地址由宿主决定，界面只读
const serverPinned = ref(isServerPinned());

const isBioClient = ref(isBioSupported());
const bioSubtitleText = computed(() => t(isHarmonyBio() ? 'bio.subtitleHarmony' : 'bio.subtitle'));
const bioUnsupportedText = computed(() => t(isHarmonyBio() ? 'bio.unsupportedHarmony' : 'bio.unsupported'));
const bio = reactive({
  available: false, enrolled: false, username: '', busy: false, password: '',
  // 本机在其他服务器上的绑定（方案 A：一台机器可绑定多台服务器）
  others: [] as { server: string; username: string; name: string }[]
});
async function refreshBio() {
  const current = getServerUrl();
  bio.others = listBioBindings().filter((b) => b.server !== current);
  if (!isBioClient.value) return;
  try {
    const s = await bioStatus(true);
    bio.available = s.available; bio.enrolled = s.enrolled; bio.username = s.username;
  } catch { /* 取不到宿主状态时保持未启用 */ }
}
/** 仅移除本机记录：服务端凭证需登录那台服务器后撤销 */
async function forgetBinding(server: string) {
  await forgetBioBinding(server);
  await refreshBio();
  toast(t('bio.forgot'));
}
async function enableBio() {
  bio.busy = true;
  try {
    await enrollBio(session.user?.username || '', bio.password);
    bio.password = '';
    await refreshBio();
    toast(t('bio.enrolled'));
  } catch (e: any) { toast(bioErrorText(e) || t('c.error'), 'error'); }
  finally { bio.busy = false; }
}
async function disableBio() {
  bio.busy = true;
  try { await revokeBio(); await refreshBio(); toast(t('bio.revoked')); }
  catch (e: any) { toast(e.message || t('c.error'), 'error'); }
  finally { bio.busy = false; }
}
onMounted(() => {
  // 挂载时再判定一次：鸿蒙桥可能晚于组件创建注入
  isBioClient.value = isBioSupported();
  void refreshBio();
});
const testState = ref<'idle' | 'ok' | 'fail'>('idle');
const importEl = ref<HTMLInputElement | null>(null);
const security = reactive({ autoLock: 15, clipboardClear: 30, maskPassword: true });
const themes = [{ key: 'light', icon: 'sun' }, { key: 'dark', icon: 'moon' }, { key: 'system', icon: 'system' }] as const;
const langOptions = computed(() => Object.entries(LOCALE_META)
  .map(([value, meta]) => ({ value, label: meta.name, description: meta.short })));

async function saveSecurity(patch: any) {
  try { await updatePrefs(patch); toast(t('c.saved')); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function testConnection() {
  if (!serverPinned.value) server.value = setServerUrl(server.value);
  testState.value = 'idle';
  try { await api('/api/health'); testState.value = 'ok'; }
  catch { testState.value = 'fail'; }
}
/**
 * 保存服务器地址。地址真的变了就清空旧服务器的令牌 / 用户 / 站点缓存并重新拉 meta：
 * 旧会话在新服务器上无效，界面会回到登录页用新地址重新登录，
 * 避免「改了地址但看起来还是同一台服务器 / 同一份数据」。
 */
async function changeServer() {
  if (serverPinned.value) return;
  const next = normalizeServerUrl(server.value);
  const prev = getServerUrl();
  server.value = next;
  if (next === prev) return;
  setServerUrl(next);
  resetForServerChange();
  testState.value = 'idle';
  toast(t('set.serverChanged'), 'info');
  refreshMeta(true).catch(() => { /* 取不到站点信息时用默认值 */ });
}
async function exportData() {
  try {
    const data = await api('/api/export');
    saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `long-password-note-export-${new Date().toISOString().slice(0, 10)}.json`);
    toast(t('c.export') + ' ✓');
  } catch (e: any) { toast(e.message, 'error'); }
}
async function importData(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    const text = new TextDecoder().decode(Uint8Array.from(atob(await fileToBase64(f)), (c) => c.charCodeAt(0)));
    const data = JSON.parse(text);
    if (!['LongPasswordNote', 'Aegis'].includes(data.app)) throw new Error(t('c.error'));
    const r = await api<any>('/api/import', { method: 'POST', body: { data } });
    const n = (r.imported?.vault || 0) + (r.imported?.ledger || 0) + (r.imported?.notes || 0);
    toast(t('set.imported', { n }));
  } catch (err: any) { toast(err.message || t('c.error'), 'error'); }
  if (importEl.value) importEl.value.value = '';
}
const references = [
  { name: 'Vaultwarden', desc: 'Bitwarden 兼容的轻量密码服务器', url: 'https://github.com/dani-garcia/vaultwarden' },
  { name: 'Bitwarden', desc: '端到端加密密码管理参考实现', url: 'https://github.com/bitwarden/clients' },
  { name: 'AppFlowy', desc: '跨平台笔记与工作区设计参考', url: 'https://github.com/AppFlowy-IO/AppFlowy' },
  { name: 'Firefly III', desc: '自托管记账与分类体系参考', url: 'https://github.com/firefly-iii/firefly-iii' },
  { name: 'fnOS Developer', desc: '飞牛 .fpk 应用打包规范', url: 'https://developer.fnnas.com/docs/guide/' }
];

const ICON_OPTIONS: SelectOption[] = [
  { value: 'folder', label: '文件夹', icon: 'folder' },
  { value: 'key', label: '钥匙', icon: 'key' },
  { value: 'wallet', label: '钱包', icon: 'wallet' },
  { value: 'coins', label: '现金', icon: 'coins' },
  { value: 'creditCard', label: '银行卡', icon: 'creditCard' },
  { value: 'loan', label: '贷款', icon: 'loan' },
  { value: 'huabei', label: '花呗', icon: 'huabei' },
  { value: 'interest', label: '利息', icon: 'interest' },
  { value: 'home', label: '居家', icon: 'home' },
  { value: 'cart', label: '购物', icon: 'cart' },
  { value: 'car', label: '交通', icon: 'car' },
  { value: 'coffee', label: '餐饮', icon: 'coffee' },
  { value: 'heart', label: '医疗', icon: 'heart' },
  { value: 'film', label: '娱乐', icon: 'film' },
  { value: 'briefcase', label: '工资', icon: 'briefcase' },
  { value: 'smartphone', label: '通讯', icon: 'smartphone' },
  { value: 'trendingUp', label: '理财', icon: 'trendingUp' },
  { value: 'book', label: '账本', icon: 'book' },
  { value: 'star', label: '星标', icon: 'star' },
  { value: 'shield', label: '盾牌', icon: 'shield' },
  { value: 'tag', label: '标签', icon: 'tag' },
  { value: 'globe', label: '网络', icon: 'globe' },
  { value: 'refresh', label: '订阅', icon: 'refresh' },
  { value: 'sparkles', label: '礼金', icon: 'sparkles' },
  { value: 'receipt', label: '票据', icon: 'receipt' },
  { value: 'mail', label: '邮件', icon: 'mail' },
  { value: 'cloudDrive', label: '网盘', icon: 'cloudDrive' },
  { value: 'cloudServer', label: '云服务器', icon: 'cloudServer' },
  { value: 'appWindow', label: 'APP', icon: 'appWindow' },
  { value: 'database', label: '数据库', icon: 'database' },
  { value: 'code', label: '开发/代码', icon: 'code' },
  { value: 'keySquare', label: '密钥/证书', icon: 'keySquare' },
  { value: 'wifi', label: 'Wi-Fi/路由器', icon: 'wifi' },
  { value: 'laptop', label: '电脑设备', icon: 'laptop' },
  { value: 'share', label: '社交', icon: 'share' },
  { value: 'gamepad', label: '游戏', icon: 'gamepad' }
];

// 记账功能专用图标集合：在通用集合基础上补充支付方式图标
const LEDGER_ICON_OPTIONS: SelectOption[] = [
  ...ICON_OPTIONS,
  { value: 'wechat', label: '微信', icon: 'wechat' },
  { value: 'alipay', label: '支付宝', icon: 'alipay' }
];

const labels = ref<{ folders: LabelItem[]; accounts: LabelItem[]; catExpense: LabelItem[]; catIncome: LabelItem[] }>({ folders: [], accounts: [], catExpense: [], catIncome: [] });
// 顶部统计卡：整体开关，默认开（兼容旧版 4 个独立开关的数据）
const vaultCards = ref(true);
const ledgerCards = ref(true);
function cardsOn(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (v && typeof v === 'object') {
    const vals = Object.values(v as Record<string, unknown>);
    return !vals.length || vals.some((x) => x !== false);
  }
  return true;
}
function syncLists() {
  const p = session.user?.prefs;
  labels.value = {
    folders: (p?.folders || []).slice(),
    accounts: (p?.accounts || []).slice(),
    catExpense: (p?.categories?.expense || []).slice(),
    catIncome: (p?.categories?.income || []).slice()
  };
  vaultCards.value = cardsOn(p?.vaultCards);
  ledgerCards.value = cardsOn(p?.ledgerCards);
}
async function saveFolders() {
  try { await updatePrefs({ folders: labels.value.folders }); toast(t('c.saved')); }
  catch (e: any) { toast(e.message || t('c.error'), 'error'); }
}

async function saveAccounts() {
  try { await updatePrefs({ accounts: labels.value.accounts }); toast(t('c.saved')); }
  catch (e: any) { toast(e.message || t('c.error'), 'error'); }
}
async function saveCategories() {
  try { await updatePrefs({ categories: { expense: labels.value.catExpense, income: labels.value.catIncome } }); toast(t('c.saved')); }
  catch (e: any) { toast(e.message || t('c.error'), 'error'); }
}
function saveVaultCards() { updatePrefs({ vaultCards: vaultCards.value }); }
function saveLedgerCards() { updatePrefs({ ledgerCards: ledgerCards.value }); }

onMounted(async () => {
  try { await refreshUser(); } catch { /* 离线时沿用本地缓存 */ }
  const p = session.user?.prefs;
  if (p) Object.assign(security, { autoLock: p.autoLock, clipboardClear: p.clipboardClear, maskPassword: p.maskPassword });
  syncLists();
});
</script>

<template>
  <div class="page">
    <div class="page-head"><div><h1>{{ t('set.title') }}</h1><p>{{ t('set.subtitle') }}</p></div></div>

    <div class="card-flow">
      <div class="card">
        <div class="card-head"><h3><Icon name="palette" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.appearance') }}</h3></div>
        <div class="card-body">
          <div class="field mb-16">
            <label class="field-label">{{ t('c.theme') }}</label>
            <div class="segmented" style="width:100%">
              <button v-for="item in themes" :key="item.key" style="flex:1;justify-content:center" :class="{ active: ui.theme === item.key }" @click="setTheme(item.key)">
                <Icon :name="item.icon" /> {{ t('c.' + item.key) }}
              </button>
            </div>
            <span class="field-hint">{{ t('set.themeHint') }}</span>
          </div>
          <div class="field mb-16">
            <label class="field-label">{{ t('c.accent') }}</label>
            <div class="row wrap" style="gap:9px">
              <button v-for="a in ACCENTS" :key="a.value" class="color-dot" :class="{ active: ui.accent.toLowerCase() === a.value }" :style="{ background: a.value, width: '28px', height: '28px', borderRadius: '9px' }" :title="a.name" @click="setAccent(a.value)" />
              <label class="color-dot" style="width:28px;height:28px;border-radius:9px;display:grid;place-items:center;background:var(--surface-3);color:var(--text-2)">
                <Icon name="plus" :size="14" /><input type="color" style="position:absolute;opacity:0;width:0;height:0" :value="ui.accent" @input="setAccent(($event.target as HTMLInputElement).value)" />
              </label>
            </div>
            <span class="field-hint">{{ t('set.accentHint') }}</span>
          </div>
          <div class="field mb-16">
            <label class="field-label">{{ t('c.language') }}</label>
            <SelectMenu :model-value="ui.lang" :options="langOptions" icon="languages" :aria-label="t('c.language')" @update:model-value="setLang" />
            <span class="field-hint">{{ t('set.langHint') }}</span>
          </div>
          <div class="field mb-16">
            <label class="field-label">{{ t('set.density') }}</label>
            <div class="segmented" style="width:100%">
              <button style="flex:1;justify-content:center" :class="{ active: ui.density === 'comfortable' }" @click="setDensity('comfortable')">{{ t('set.comfortable') }}</button>
              <button style="flex:1;justify-content:center" :class="{ active: ui.density === 'compact' }" @click="setDensity('compact')">{{ t('set.compact') }}</button>
            </div>
          </div>
          <div class="field">
            <label class="field-label">{{ t('set.glass') }}</label>
            <div class="segmented" style="width:100%">
              <button style="flex:1;justify-content:center" :class="{ active: ui.glass === 'on' }" @click="setGlass('on')">{{ t('set.glassOn') }}</button>
              <button style="flex:1;justify-content:center" :class="{ active: ui.glass === 'off' }" @click="setGlass('off')">{{ t('set.glassOff') }}</button>
            </div>
            <span class="field-hint">{{ t('set.glassHint') }}</span>
          </div>
          <div class="callout mt-16"><Icon name="checkCircle" /><span>{{ t('set.autoSaved') }}</span></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3><Icon name="key" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.featureVault') }}</h3></div>
        <div class="card-body">
          <div class="switch-row">
            <div><div class="sw-label">{{ t('set.vaultCards') }}</div><div class="sw-hint">{{ t('set.vaultCardsHint') }}</div></div>
            <span class="switch"><input v-model="vaultCards" type="checkbox" @change="saveVaultCards" /><span class="track" /></span>
          </div>
          <LabelTagList v-model="labels.folders" :title="t('set.folderEditor')" :hint="t('set.folderHint')" :options="ICON_OPTIONS" default-icon="folder" :placeholder="t('set.addItem')" @change="saveFolders" />
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3><Icon name="wallet" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.featureLedger') }}</h3></div>
        <div class="card-body">
          <div class="switch-row">
            <div><div class="sw-label">{{ t('set.ledgerCards') }}</div><div class="sw-hint">{{ t('set.ledgerCardsHint') }}</div></div>
            <span class="switch"><input v-model="ledgerCards" type="checkbox" @change="saveLedgerCards" /><span class="track" /></span>
          </div>
          <LabelTagList v-model="labels.catExpense" :title="t('set.catExpense')" :hint="t('set.catHint')" :options="LEDGER_ICON_OPTIONS" default-icon="cart" :placeholder="t('set.addItem')" @change="saveCategories" />
          <LabelTagList v-model="labels.catIncome" :title="t('set.catIncome')" :hint="t('set.catHint')" :options="LEDGER_ICON_OPTIONS" default-icon="briefcase" :placeholder="t('set.addItem')" @change="saveCategories" />
          <LabelTagList v-model="labels.accounts" :title="t('set.accountEditor')" :hint="t('set.accountHint')" :options="LEDGER_ICON_OPTIONS" default-icon="wallet" :placeholder="t('set.addItem')" @change="saveAccounts" />
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3><Icon name="database" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.data') }}</h3></div>
        <div class="card-body">
          <div class="list-row"><div class="ledger-icon"><Icon name="fileDown" /></div><div class="lr-main"><div class="lr-title">{{ t('set.exportData') }}</div><div class="lr-sub">{{ t('set.exportHint') }}</div></div><button class="btn sm" @click="exportData">{{ t('c.export') }}</button></div>
          <div class="list-row"><div class="ledger-icon"><Icon name="file" /></div><div class="lr-main"><div class="lr-title">{{ t('set.importData') }}</div><div class="lr-sub">{{ t('set.importHint') }}</div></div><button class="btn sm" @click="importEl?.click()">{{ t('c.import') }}</button></div>
          <input ref="importEl" type="file" accept=".json,application/json" style="display:none" @change="importData" />
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3><Icon name="shieldCheck" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.security') }}</h3></div>
        <div class="card-body" style="padding-top:6px;padding-bottom:6px">
          <div class="switch-row">
            <div><div class="sw-label">{{ t('set.mask') }}</div><div class="sw-hint">{{ t('set.maskHint') }}</div></div>
            <span class="switch"><input v-model="security.maskPassword" type="checkbox" @change="saveSecurity({ maskPassword: security.maskPassword })" /><span class="track" /></span>
          </div>
          <div class="switch-row">
            <div><div class="sw-label">{{ t('set.autoLock') }}</div><div class="sw-hint">{{ t('set.autoLockHint') }}</div></div>
            <input v-model.number="security.autoLock" class="input" type="number" min="0" max="1440" style="width:88px" @change="saveSecurity({ autoLock: security.autoLock })" />
          </div>
          <div class="switch-row">
            <div><div class="sw-label">{{ t('set.clipboard') }}</div><div class="sw-hint">{{ t('set.clipboardHint') }}</div></div>
            <input v-model.number="security.clipboardClear" class="input" type="number" min="0" max="600" style="width:88px" @change="saveSecurity({ clipboardClear: security.clipboardClear })" />
          </div>
        </div>
      </div>

      <div v-if="isBioClient" class="card">
        <div class="card-head"><h3><Icon name="shieldCheck" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('bio.title') }}</h3></div>
        <div class="card-body">
          <div class="list-row">
            <div class="ledger-icon"><Icon name="key" /></div>
            <div class="lr-main">
              <div class="lr-title">{{ bio.enrolled ? t('bio.enabled') : t('bio.disabled') }}<span v-if="bio.enrolled" class="dim fs-12"> · {{ t('bio.account') }} {{ bio.username }}</span></div>
              <div class="lr-sub">{{ bio.available ? bioSubtitleText : bioUnsupportedText }}</div>
            </div>
            <button v-if="bio.enrolled" class="btn sm" :disabled="bio.busy" @click="disableBio">{{ t('bio.disable') }}</button>
          </div>
          <div v-if="!bio.enrolled" class="field mt-8">
            <label class="field-label">{{ t('bio.password') }}</label>
            <div class="row" style="gap:8px">
              <input v-model="bio.password" class="input" type="password" autocomplete="new-password" :placeholder="t('bio.password')" @keyup.enter="enableBio" />
              <button class="btn primary" :disabled="bio.busy || !bio.password" @click="enableBio"><Icon name="checkCircle" /> {{ t('bio.enable') }}</button>
            </div>
          </div>
          <!-- 本机在其他服务器上的绑定：仅可移除本地记录，服务端凭证需登录对应服务器撤销 -->
          <div v-if="bio.others.length" class="mt-8">
            <div class="field-label" style="margin-bottom:6px">{{ t('bio.otherServers') }}</div>
            <div v-for="b in bio.others" :key="b.server" class="list-row">
              <div class="ledger-icon"><Icon name="server" /></div>
              <div class="lr-main">
                <div class="lr-title">{{ b.server }}</div>
                <div class="lr-sub">{{ t('bio.account') }} {{ b.username }}</div>
              </div>
              <button class="icon-btn" :title="t('bio.forget')" @click="forgetBinding(b.server)"><Icon name="trash" :size="16" /></button>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3><Icon name="server" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.server') }}</h3></div>
        <div class="card-body">
          <div class="field"><label class="field-label">{{ t('auth.server') }}</label>
            <div class="row"><input v-model="server" class="input" :disabled="serverPinned" :placeholder="t('set.serverPlaceholder')" @change="changeServer" /><button class="btn" @click="testConnection"><Icon name="zap" /> {{ t('set.test') }}</button></div>
            <span class="field-hint">{{ serverPinned ? t('auth.serverPinned') : t('set.serverHint') }}</span>
          </div>
          <div v-if="testState === 'ok'" class="callout mt-16" style="background:rgb(var(--green-rgb) / .08);border-color:rgb(var(--green-rgb) / .2)"><Icon name="checkCircle" style="color:var(--green)" /><span>{{ t('set.connected') }}</span></div>
          <div v-else-if="testState === 'fail'" class="callout danger mt-16"><Icon name="alert" /><span>{{ t('set.connectFailed') }}</span></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3><Icon name="info" :size="16" style="vertical-align:-3px;margin-right:7px" />{{ t('set.about') }}</h3><span class="badge accent">v{{ session.meta?.version || '1.2.24' }}</span></div>
        <div class="card-body">
          <p class="muted fs-13 mb-16">{{ t('set.aboutText') }}</p>
          <div class="release-block" v-if="changelogItems.length || updatedAtText">
            <div class="kv"><span>{{ t('set.updatedAt') }}</span><b class="mono">{{ updatedAtText || '—' }}</b></div>
            <div class="section-title mt-12">{{ t('set.releaseNotes') }}</div>
            <ul class="release-list">
              <li v-for="(item, i) in previewItems" :key="i">{{ item }}</li>
            </ul>
            <button v-if="changelogItems.length > PREVIEW_LIMIT" class="btn sm mt-8" @click="showReleaseModal = true">{{ t('set.releaseMore') }}</button>
          </div>
          <div class="section-title mt-16">{{ t('set.openSource') }}</div>
          <div class="grid g3">
            <a v-for="r in references" :key="r.name" :href="r.url" target="_blank" rel="noopener noreferrer" class="quick-btn" style="text-decoration:none;color:inherit">
              <Icon name="github" /><span style="min-width:0"><b style="display:block">{{ r.name }}</b><small class="dim truncate" style="display:block;font-size:10.5px">{{ r.desc }}</small></span>
            </a>
          </div>
        </div>
      </div>
    </div>

  </div>

  <Modal :open="showReleaseModal" :title="t('set.releaseNotes')" @close="showReleaseModal = false">
    <div class="kv mb-12" v-if="updatedAtText"><span>{{ t('set.updatedAt') }}</span><b class="mono">{{ updatedAtText }}</b></div>
    <ul class="release-list full">
      <li v-for="(item, i) in changelogItems" :key="i">{{ item }}</li>
    </ul>
  </Modal>
</template>
