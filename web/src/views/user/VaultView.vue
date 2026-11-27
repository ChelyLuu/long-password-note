<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import StatCard from '../../components/StatCard.vue';
import Modal from '../../components/Modal.vue';
import EmptyState from '../../components/EmptyState.vue';
import TagInput from '../../components/TagInput.vue';
import SelectMenu from '../../components/SelectMenu.vue';
import { api } from '../../api';
import { ACCENTS, session, confirm, toast, consumeQuickCreate, pendingCreate } from '../../state';
import { t } from '../../locales';
import { copyText, toCSV, downloadText, passwordStrength, fileToBase64, formatDate, generateClientPassword } from '../../utils/format';
import type { VaultItem, SelectOption, LabelItem } from '../../types';

const items = ref<VaultItem[]>([]);
const loading = ref(true);
const query = ref('');
const folder = ref('');
const favoriteOnly = ref(false);
const viewMode = ref<'grid' | 'list'>('grid');
const revealed = ref<string[]>([]);
const modal = ref(false);
const editing = ref<VaultItem | null>(null);
const saving = ref(false);
const showPassword = ref(false);
const fileEl = ref<HTMLInputElement | null>(null);

const emptyForm = () => ({ title: '', username: '', password: '', url: '', notes: '', folder: '', tags: [] as string[], favorite: false });
const form = reactive(emptyForm());

const genOpen = ref(false);
const genFromCreate = ref(false);
const gen = reactive({ length: 18, lower: true, upper: true, digit: true, symbol: true });
const generated = ref('');

const folders = computed(() => [...new Set(items.value.map((i) => i.folder).filter(Boolean))]);

// 分组图标：优先用「设置 → 分组标签」里配置的图标，未配置时按分组名关键字推断，
// 避免所有分组按钮都退化成同一个文件夹图标。
const FOLDER_ICON_HINTS: Array<[RegExp, string]> = [
  [/邮箱|邮件|mail/i, 'mail'],
  [/网盘|云盘|drive/i, 'cloudDrive'],
  [/云服|服务器|主机|vps|server|hosting/i, 'cloudServer'],
  [/路由|wifi|wi-fi|网络设备/i, 'wifi'],
  [/设备|电脑|笔电|laptop|desktop|pc\b|本本|台式/i, 'laptop'],
  [/网站|网址|网页|官网|web|site/i, 'globe'],
  [/应用|软件|程序|app/i, 'appWindow'],
  [/数据库|db|mysql|redis|sql|mongo/i, 'database'],
  [/开发|代码|code|dev|git|ide/i, 'code'],
  [/密钥|证书|令牌|token|key|api/i, 'keySquare'],
  [/社交|好友|聊天|social|chat/i, 'share'],
  [/游戏|game/i, 'gamepad'],
  [/银行|金融|支付|bank|card/i, 'creditCard'],
  [/工作|公司|办公|office|work/i, 'briefcase']
];
const folderIconMap = computed(() => {
  const map = new Map<string, string>();
  (session.user?.prefs?.folders || []).forEach((f: LabelItem) => map.set(f.value, f.icon || ''));
  return map;
});
function folderIcon(name: string): string {
  const configured = folderIconMap.value.get(name);
  // 设置里显式选过（且不是默认文件夹）就沿用，否则按名称推断
  if (configured && configured !== 'folder') return configured;
  for (const [re, icon] of FOLDER_ICON_HINTS) if (re.test(name)) return icon;
  return 'folder';
}

const folderOptions = computed<SelectOption[]>(() => {
  const names = new Set<string>(folderIconMap.value.keys());
  items.value.forEach((i) => { if (i.folder) names.add(i.folder); });
  const current = form.folder.trim();
  if (current) names.add(current);
  return [
    { value: '', label: t('vault.noFolder'), icon: 'minus' },
    ...[...names].map((v) => ({ value: v, label: v, icon: folderIcon(v) }))
  ];
});
function pickFolder(value: string) { form.folder = value; }
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return items.value.filter((i) => (!q || [i.title, i.username, i.url, i.folder, ...i.tags].join(' ').toLowerCase().includes(q))
    && (!folder.value || i.folder === folder.value) && (!favoriteOnly.value || i.favorite));
});
const weakCount = computed(() => items.value.filter((i) => passwordStrength(i.password) <= 1).length);
const showCards = computed(() => (session.user?.prefs?.vaultCards as any) !== false);
const strengthLevels = ['c.weak', 'c.fair', 'c.good', 'c.strong', 'c.strong'];
const pwdScore = computed(() => passwordStrength(form.password));
const genScore = computed(() => passwordStrength(generated.value));

function logoColor(s: string) {
  let n = 0; for (const c of s) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return ACCENTS[n % ACCENTS.length].value;
}
async function load() {
  loading.value = true;
  try { items.value = await api<VaultItem[]>('/api/vault'); }
  catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
function openCreate() {
  editing.value = null;
  Object.assign(form, emptyForm());
  modal.value = true;
}
function openEdit(item: VaultItem) {
  editing.value = item;
  Object.assign(form, { ...item, tags: [...(item.tags || [])] });
  modal.value = true;
}

// 卡片/列表行点击预览：只读详情，密码默认遮罩，可显示、复制或跳转编辑
const preview = ref<VaultItem | null>(null);
const previewRevealed = ref(false);
const previewMasked = computed(() => !previewRevealed.value && session.user?.prefs?.maskPassword !== false);
function openPreview(item: VaultItem) {
  preview.value = item;
  previewRevealed.value = false;
}
function closePreview() { preview.value = null; previewRevealed.value = false; }
function editFromPreview() {
  const item = preview.value;
  closePreview();
  if (item) openEdit(item);
}
function onItemClick(e: MouseEvent, item: VaultItem) {
  // 卡片内的操作按钮/链接保持各自行为，不触发预览
  if ((e.target as HTMLElement).closest('button, a, input, select, textarea, label')) return;
  openPreview(item);
}
async function save() {
  if (!form.title.trim()) { toast(t('c.required'), 'error'); return; }
  saving.value = true;
  try {
    const payload = { ...form, tags: [...form.tags] };
    if (editing.value) await api(`/api/vault/${editing.value.id}`, { method: 'PUT', body: payload });
    else await api('/api/vault', { method: 'POST', body: payload });
    modal.value = false;
    toast(editing.value ? t('c.updated') : t('c.created'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  saving.value = false;
}
async function remove(item: VaultItem) {
  if (!await confirm(t('c.delete') + ' · ' + item.title, t('vault.deleteConfirm'), true, t('c.delete'))) return;
  try { await api(`/api/vault/${item.id}`, { method: 'DELETE' }); toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function toggleFav(item: VaultItem) {
  try {
    await api(`/api/vault/${item.id}`, { method: 'PUT', body: { ...item, favorite: !item.favorite } });
    item.favorite = !item.favorite;
  } catch (e: any) { toast(e.message, 'error'); }
}
function toggleReveal(id: string) {
  const i = revealed.value.indexOf(id);
  if (i >= 0) revealed.value.splice(i, 1); else revealed.value.push(id);
}
async function copy(value: string, secret = false) {
  if (!value) return;
  await copyText(value);
  toast(t('c.copied'));
  if (secret) {
    const secs = Number(session.user?.prefs?.clipboardClear ?? 30);
    if (secs > 0) setTimeout(async () => { try { await copyText(' '); } catch { /* noop */ } }, secs * 1000);
  }
}
async function generate() {
  try { const r = await api<{ password: string }>('/api/vault/generate', { method: 'POST', body: { ...gen } }); generated.value = r.password; }
  catch { generated.value = generateClientPassword(Number(gen.length) || 18); }
}
function openGenerator(fromCreate: boolean) {
  genFromCreate.value = fromCreate;
  generated.value = '';
  genOpen.value = true;
  generate();
}
function useGenerated() { form.password = generated.value; genOpen.value = false; toast(t('c.apply')); }
function exportCsv() {
  const rows = items.value.map((i) => [i.title, i.username, i.password, i.url, i.folder, i.tags.join('|'), i.notes]);
  downloadText(toCSV([t('c.name'), t('vault.username'), t('vault.password'), t('vault.url'), t('c.folder'), t('c.tags'), t('vault.notes')], rows), 'long-password-note-vault.csv');
  toast(t('c.export') + ' ✓', 'info');
}
async function importFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    const text = new TextDecoder().decode(Uint8Array.from(atob(await fileToBase64(f)), (c) => c.charCodeAt(0)));
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : (parsed.vault || []);
    const r = await api<{ imported: number }>('/api/vault/import', { method: 'POST', body: { items: list } });
    toast(t('set.imported', { n: r.imported }));
    await load();
  } catch (err: any) { toast(err.message || t('c.error'), 'error'); }
  if (fileEl.value) fileEl.value.value = '';
}
/** 消费顶部栏登记的「快速新建密码」意图（挂载时补做，已在本页时即时响应） */
function flushQuickCreate() { if (consumeQuickCreate('vault')) openCreate(); }
watch(pendingCreate, (v) => { if (v === 'vault') flushQuickCreate(); });
onMounted(() => { load(); flushQuickCreate(); });
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('vault.title') }}</h1><p>{{ t('vault.subtitle') }}</p></div>
      <div class="page-actions">
        <button class="btn only-desktop" @click="exportCsv"><Icon name="download" /> {{ t('vault.exportCsv') }}</button>
        <button class="btn only-desktop" @click="fileEl?.click()"><Icon name="upload" /> {{ t('c.import') }}</button>
        <input ref="fileEl" type="file" accept=".json,application/json" style="display:none" @change="importFile" />
        <button class="btn" @click="openGenerator(false)"><Icon name="wand" /> {{ t('vault.generator') }}</button>
        <button class="btn primary" @click="openCreate"><Icon name="plus" /> {{ t('vault.add') }}</button>
      </div>
    </div>

    <div v-if="showCards" class="grid g4 overview-stats" style="margin-bottom:18px">
      <StatCard icon="key" :label="t('home.vaultCount')" :value="items.length" primary :loading="loading" />
      <StatCard icon="star" tone="amber" :label="t('vault.favorites')" :value="items.filter(i => i.favorite).length" :loading="loading" />
      <StatCard icon="folder" tone="blue" :label="t('c.folder')" :value="folders.length" :loading="loading" />
      <StatCard icon="shieldAlert" tone="red" :label="t('vault.weakLabel')" :value="weakCount" :loading="loading" />
    </div>

    <div class="toolbar vault-top">
      <div class="input-icon"><Icon name="search" /><input v-model="query" class="input" :placeholder="t('c.search')" /></div>
      <div class="spacer" />
      <div class="btn-group">
        <button class="btn sm" :class="{ active: viewMode === 'grid' }" @click="viewMode = 'grid'"><Icon name="grid" /></button>
        <button class="btn sm" :class="{ active: viewMode === 'list' }" @click="viewMode = 'list'"><Icon name="list" /></button>
      </div>
      <button class="btn sm" :title="t('vault.refresh')" @click="load"><Icon name="refresh" /></button>
    </div>

    <div class="vault-filters">
      <button class="chip" :class="{ active: !folder }" @click="folder = ''">{{ t('vault.allFolders') }}</button>
      <button v-for="f in folders" :key="f" class="chip" :class="{ active: folder === f }" @click="folder = f"><Icon :name="folderIcon(f)" :size="13" /> {{ f }}</button>
      <button class="chip" :class="{ active: favoriteOnly }" @click="favoriteOnly = !favoriteOnly"><Icon name="star" :size="13" /> {{ t('vault.favorites') }}</button>
    </div>

    <div v-if="loading" class="grid g3"><div v-for="i in 6" :key="i" class="card" style="height:170px;padding:16px"><div class="skeleton" style="width:45%;height:16px" /><div class="skeleton mt-16" style="width:70%;height:12px" /><div class="skeleton mt-16" style="width:100%;height:34px" /></div></div>

    <EmptyState v-else-if="!filtered.length" icon="key" :title="query || folder || favoriteOnly ? t('c.empty') : t('vault.empty')" :hint="query || folder || favoriteOnly ? t('c.emptyHint') : t('vault.emptyHint')">
      <button class="btn primary" @click="openCreate"><Icon name="plus" /> {{ t('vault.add') }}</button>
    </EmptyState>

    <div v-else-if="viewMode === 'grid'" class="vault-grid">
      <div v-for="v in filtered" :key="v.id" class="vault-card" role="button" tabindex="0" :title="t('c.preview')"
        @click="onItemClick($event, v)" @keydown.enter.self.prevent="openPreview(v)" @keydown.space.self.prevent="openPreview(v)">
        <div class="vc-head">
          <div class="vault-logo" :style="{ background: logoColor(v.title) }">{{ v.title.slice(0, 1).toUpperCase() }}</div>
          <div style="flex:1;min-width:0">
            <h4 class="truncate">{{ v.title }}</h4>
            <div class="vc-user truncate">{{ v.username || '—' }}</div>
          </div>
          <button class="fav-btn" :class="{ on: v.favorite }" @click="toggleFav(v)"><Icon name="star" /></button>
        </div>
        <div class="vc-secret">
          <span :title="revealed.includes(v.id) ? v.password : ''">{{ revealed.includes(v.id) ? v.password : (session.user?.prefs?.maskPassword === false ? v.password : t('c.mask')) }}</span>
          <button class="icon-btn sm" :title="t('c.show')" @click="toggleReveal(v.id)"><Icon :name="revealed.includes(v.id) ? 'eyeOff' : 'eye'" :size="15" /></button>
          <button class="icon-btn sm" :title="t('vault.copyPwd')" @click="copy(v.password, true)"><Icon name="copy" :size="15" /></button>
        </div>
        <div class="row wrap mt-8" style="gap:5px">
          <span class="tag">{{ v.folder }}</span>
          <span v-for="tag in v.tags.slice(0, 2)" :key="tag" class="tag accent">{{ tag }}</span>
          <span v-if="v.password" class="tag" :style="{ color: passwordStrength(v.password) >= 3 ? 'var(--green)' : 'var(--amber)' }">{{ t(strengthLevels[passwordStrength(v.password)] || 'c.unknown') }}</span>
        </div>
        <div class="vc-foot">
          <span class="dim fs-12">{{ t('vault.updated', { date: formatDate(v.updatedAt) }) }}</span>
          <div class="spacer" />
          <a v-if="v.url" class="icon-btn sm" :href="v.url" target="_blank" rel="noopener noreferrer" :title="t('vault.website')"><Icon name="external" :size="15" /></a>
          <button class="icon-btn sm" :title="t('vault.copyUser')" @click="copy(v.username)"><Icon name="user" :size="15" /></button>
          <button class="icon-btn sm" @click="openEdit(v)"><Icon name="pencil" :size="15" /></button>
          <button class="icon-btn sm" style="color:var(--red)" @click="remove(v)"><Icon name="trash" :size="15" /></button>
        </div>
      </div>
    </div>

    <div v-else class="card table-wrap">
      <table class="table">
        <thead><tr><th>{{ t('c.name') }}</th><th>{{ t('vault.username') }}</th><th>{{ t('vault.password') }}</th><th>{{ t('c.folder') }}</th><th>{{ t('c.updatedAt') }}</th><th></th></tr></thead>
        <tbody>
          <tr v-for="v in filtered" :key="v.id" class="vault-row" @click="onItemClick($event, v)">
            <td class="cell-strong"><div class="row"><div class="vault-logo" style="width:28px;height:28px;font-size:12px;border-radius:8px" :style="{ background: logoColor(v.title) }">{{ v.title.slice(0, 1).toUpperCase() }}</div>{{ v.title }}</div></td>
            <td class="mono muted">{{ v.username }}</td>
            <td class="mono">{{ revealed.includes(v.id) ? v.password : t('c.mask') }}</td>
            <td><span class="tag">{{ v.folder }}</span></td>
            <td class="dim">{{ formatDate(v.updatedAt) }}</td>
            <td><div class="td-actions">
              <button class="icon-btn sm" @click="toggleReveal(v.id)"><Icon :name="revealed.includes(v.id) ? 'eyeOff' : 'eye'" :size="15" /></button>
              <button class="icon-btn sm" @click="copy(v.password, true)"><Icon name="copy" :size="15" /></button>
              <button class="icon-btn sm" @click="openEdit(v)"><Icon name="pencil" :size="15" /></button>
              <button class="icon-btn sm" style="color:var(--red)" @click="remove(v)"><Icon name="trash" :size="15" /></button>
            </div></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="!!preview" :title="preview?.title || ''" :subtitle="t('vault.detail')" width="normal" @close="closePreview">
      <template v-if="preview">
        <div class="vault-detail-head">
          <div class="vault-logo" :style="{ background: logoColor(preview?.title || '') }">{{ (preview?.title || '').slice(0, 1).toUpperCase() }}</div>
          <div style="flex:1;min-width:0">
            <h4 class="truncate">{{ preview?.title }}</h4>
            <div class="vc-user truncate">{{ preview?.username || '—' }}</div>
          </div>
          <span v-if="preview?.favorite" class="badge accent"><Icon name="star" :size="12" /> {{ t('c.favorite') }}</span>
        </div>

        <div class="vault-detail">
          <div class="vd-row">
            <span class="vd-label">{{ t('vault.username') }}</span>
            <span class="vd-value mono">{{ preview?.username || '—' }}</span>
            <span class="vd-actions"><button class="icon-btn sm" :title="t('vault.copyUser')" :disabled="!preview?.username" @click="copy(preview?.username || '')"><Icon name="copy" :size="14" /></button></span>
          </div>
          <div class="vd-row">
            <span class="vd-label">{{ t('vault.password') }}</span>
            <span class="vd-value mono">{{ previewMasked ? t('c.mask') : (preview?.password || '') }}</span>
            <span class="vd-actions">
              <button class="icon-btn sm" :title="previewRevealed ? t('c.hide') : t('c.show')" @click="previewRevealed = !previewRevealed"><Icon :name="previewRevealed ? 'eyeOff' : 'eye'" :size="14" /></button>
              <button class="icon-btn sm" :title="t('vault.copyPwd')" @click="copy(preview?.password || '', true)"><Icon name="copy" :size="14" /></button>
            </span>
          </div>
          <div v-if="preview?.url" class="vd-row">
            <span class="vd-label">{{ t('vault.url') }}</span>
            <a class="vd-value truncate" :href="preview?.url" target="_blank" rel="noopener noreferrer">{{ preview?.url }}</a>
            <span class="vd-actions"><a class="icon-btn sm" :href="preview?.url" target="_blank" rel="noopener noreferrer" :title="t('vault.website')"><Icon name="external" :size="14" /></a></span>
          </div>
          <div class="vd-row">
            <span class="vd-label">{{ t('c.folder') }}</span>
            <span class="vd-value">{{ preview?.folder || t('vault.noFolder') }}</span>
          </div>
          <div v-if="preview?.tags?.length" class="vd-row">
            <span class="vd-label">{{ t('c.tags') }}</span>
            <span class="vd-value row wrap" style="gap:5px"><span v-for="tag in (preview?.tags || [])" :key="tag" class="tag accent">{{ tag }}</span></span>
          </div>
          <div v-if="preview?.notes" class="vd-row">
            <span class="vd-label">{{ t('vault.notes') }}</span>
            <span class="vd-value vd-note">{{ preview?.notes }}</span>
          </div>
          <div class="vd-row">
            <span class="vd-label">{{ t('c.strength') }}</span>
            <span class="vd-value"><span class="tag" :style="{ color: passwordStrength(preview?.password || '') >= 3 ? 'var(--green)' : 'var(--amber)' }">{{ t(strengthLevels[passwordStrength(preview?.password || '')] || 'c.unknown') }}</span></span>
          </div>
          <div class="vd-row">
            <span class="vd-label">{{ t('c.createdAt') }}</span>
            <span class="vd-value dim">{{ formatDate(preview?.createdAt || '', true) }}</span>
          </div>
          <div class="vd-row">
            <span class="vd-label">{{ t('c.updatedAt') }}</span>
            <span class="vd-value dim">{{ formatDate(preview?.updatedAt || '', true) }}</span>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="modal-actions">
          <button class="btn" @click="closePreview">{{ t('c.close') }}</button>
          <button class="btn primary" @click="editFromPreview"><Icon name="pencil" :size="14" /> {{ t('c.edit') }}</button>
        </div>
      </template>
    </Modal>

    <Modal :open="modal" :title="editing ? t('c.edit') + ' · ' + editing.title : t('vault.add')" width="normal" @close="modal = false">
      <div class="form-grid">
        <div class="field"><label class="field-label">{{ t('c.name') }}<span class="req">*</span></label><input v-model="form.title" class="input" :placeholder="t('c.name')" /></div>
        <div class="field"><label class="field-label">{{ t('vault.username') }}</label><input v-model="form.username" class="input" autocomplete="off" /></div>
        <div class="field full">
          <label class="field-label">{{ t('vault.password') }}</label>
          <div class="row">
            <div class="input-affix">
              <input v-model="form.password" :type="showPassword ? 'text' : 'password'" class="input mono" autocomplete="new-password" />
              <button type="button" class="affix-btn" :title="showPassword ? t('vault.hide') : t('vault.show')" @click="showPassword = !showPassword">
                <Icon :name="showPassword ? 'eyeOff' : 'eye'" :size="16" />
              </button>
            </div>
            <button class="btn" @click="openGenerator(true)"><Icon name="wand" /> {{ t('c.generate') }}</button>
          </div>
          <div class="row mt-8"><div class="strength-bars" style="flex:1"><i v-for="n in 4" :key="n" :class="{ on: n <= pwdScore, ['s' + pwdScore]: true }" /></div><span class="fs-12 dim">{{ t(strengthLevels[pwdScore] || 'c.none') }}</span></div>
        </div>
        <div class="field"><label class="field-label">{{ t('vault.url') }}</label><input v-model="form.url" class="input" placeholder="https://" /></div>
        <div class="field">
          <label class="field-label">{{ t('c.folder') }}</label>
          <SelectMenu :model-value="form.folder" :options="folderOptions" icon="folder"
            :placeholder="t('vault.noFolder')" :aria-label="t('c.folder')" @update:model-value="pickFolder" />
        </div>
        <div class="field full"><label class="field-label">{{ t('c.tags') }}</label><TagInput v-model="form.tags" :placeholder="t('notes.tagsHint')" /></div>
        <div class="field full"><label class="field-label">{{ t('vault.notes') }}</label><textarea v-model="form.notes" class="textarea" style="min-height:76px" /></div>
        <div class="field full"><label class="switch-row" style="padding:4px 0"><span><span class="sw-label">{{ t('c.favorite') }}</span></span><span class="switch"><input v-model="form.favorite" type="checkbox" /><span class="track" /></span></label></div>
      </div>
      <template #footer>
        <div class="modal-actions">
          <button class="btn" @click="modal = false">{{ t('c.cancel') }}</button>
          <button class="btn primary" :disabled="saving" @click="save"><Icon name="save" /> {{ t('c.save') }}</button>
        </div>
      </template>
    </Modal>

    <Modal :open="genOpen" :title="t('vault.generator')" :subtitle="t('set.security')" @close="genOpen = false">
      <div class="card pad" style="background:var(--surface-2)">
        <div class="row"><code class="mono truncate" style="flex:1;font-size:16px;letter-spacing:1px;color:var(--accent)">{{ generated }}</code>
          <button class="icon-btn" @click="generate"><Icon name="refresh" /></button>
          <button class="icon-btn" @click="copy(generated, true)"><Icon name="copy" /></button>
        </div>
        <div class="row mt-12"><div class="strength-bars" style="flex:1"><i v-for="n in 4" :key="n" :class="{ on: n <= genScore, ['s' + genScore]: true }" /></div><span class="fs-12 dim">{{ t(strengthLevels[genScore] || 'c.none') }}</span></div>
      </div>
      <div class="mt-16">
        <div class="field"><label class="field-label">{{ t('vault.length') }} · {{ gen.length }}</label><input v-model.number="gen.length" type="range" min="6" max="48" style="width:100%;accent-color:var(--accent)" /></div>
        <div class="grid g2 mt-16">
          <label v-for="k in (['lower', 'upper', 'digit', 'symbol'] as const)" :key="k" class="switch-row" style="padding:8px 0">
            <span class="sw-label">{{ t('vault.' + k) }}</span>
            <span class="switch"><input v-model="gen[k]" type="checkbox" /><span class="track" /></span>
          </label>
        </div>
      </div>
      <template #footer>
        <div class="gen-actions">
          <button class="btn" @click="generate"><Icon name="refresh" /> {{ t('vault.regenerate') }}</button>
          <button v-if="genFromCreate" class="btn primary" :disabled="!generated" @click="useGenerated"><Icon name="check" /> {{ t('vault.useThis') }}</button>
        </div>
      </template>
    </Modal>
  </div>
</template>
