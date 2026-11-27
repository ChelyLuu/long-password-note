<script setup lang="ts">
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue';
import Icon from '../../components/Icon.vue';
import Avatar from '../../components/Avatar.vue';
import EmptyState from '../../components/EmptyState.vue';
import { ACCENTS, session, confirm, toast, signOut } from '../../state';
import { api } from '../../api';
import { t } from '../../locales';
import { formatDate, relativeTime } from '../../utils/format';
import { actionLabel, auditDetailText } from '../../utils/audit';
import type { AuditItem } from '../../types';

const profile = ref<any>({ user: {}, stats: {}, sessions: [], activity: [] });
const info = reactive({ displayName: '', email: '', avatarColor: '' });
const pwd = reactive({ oldPassword: '', newPassword: '', confirm: '' });
const savingInfo = ref(false);
const savingPwd = ref(false);
const savingAvatar = ref(false);
const avatarEl = ref<HTMLInputElement | null>(null);

// 上传前在前端裁成 160x160 方形并压缩，避免大图直接写进数据库
function compressAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('canvas')); return; }
        const side = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
async function saveAvatar(avatar: string) {
  savingAvatar.value = true;
  try {
    const r = await api<any>('/api/profile', { method: 'PUT', body: { avatar } });
    if (session.user) Object.assign(session.user, r.user);
    toast(t('c.saved'));
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
  savingAvatar.value = false;
}
async function pickAvatar(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast(t('profile.avatarInvalid'), 'error'); return; }
  if (file.size > 8 * 1024 * 1024) { toast(t('profile.avatarTooLarge'), 'error'); return; }
  try { await saveAvatar(await compressAvatar(file)); }
  catch { toast(t('profile.avatarInvalid'), 'error'); }
}
async function removeAvatar() {
  if (!await confirm(t('profile.removeAvatar'), '', false, t('c.confirm'))) return;
  await saveAvatar('');
}

async function load() {
  try {
    profile.value = await api('/api/profile');
    Object.assign(info, { displayName: profile.value.user.displayName, email: profile.value.user.email, avatarColor: profile.value.user.avatarColor });
  } catch (e: any) { toast(e.message, 'error'); }
}
async function saveInfo() {
  savingInfo.value = true;
  try {
    const r = await api<any>('/api/profile', { method: 'PUT', body: { ...info } });
    if (session.user) Object.assign(session.user, r.user);
    toast(t('c.saved')); await load();
  } catch (e: any) { toast(e.message, 'error'); }
  savingInfo.value = false;
}
async function changePwd() {
  if (pwd.newPassword !== pwd.confirm) { toast(t('profile.pwdMismatch'), 'error'); return; }
  savingPwd.value = true;
  try {
    await api('/api/auth/change-password', { method: 'POST', body: { oldPassword: pwd.oldPassword, newPassword: pwd.newPassword } });
    toast(t('profile.pwdChanged'), 'info');
    setTimeout(() => signOut(), 900);
  } catch (e: any) { toast(e.message, 'error'); }
  savingPwd.value = false;
}
async function revoke(id: string) {
  if (!await confirm(t('profile.revoke'), '', false, t('c.confirm'))) return;
  try { await api(`/api/profile/sessions/${id}`, { method: 'DELETE' }); toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
const isCurrent = (s: any) => s.ua === navigator.userAgent.slice(0, 200);

const mfaSetup = ref<any>(null);
const mfaCode = ref('');
async function loadMfa() { try { mfaSetup.value = await api<any>('/api/auth/mfa/setup'); } catch { /* noop */ } }
async function enableMfa() {
  if (!mfaSetup.value || !mfaSetup.value.secret) await loadMfa();
  try { await api('/api/auth/mfa/enable', { method: 'POST', body: { code: mfaCode.value } }); toast(t('c.saved')); mfaCode.value = ''; await load(); await loadMfa(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function disableMfa() {
  try { await api('/api/auth/mfa/disable', { method: 'POST', body: { code: mfaCode.value } }); toast(t('c.saved')); mfaCode.value = ''; await load(); await loadMfa(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function revokeOthers() {
  if (!await confirm(t('profile.revokeOthersHint'), t('profile.revokeOthers'), true, t('profile.revokeOthers'))) return;
  try { await api('/api/profile/sessions', { method: 'DELETE' }); toast(t('c.saved')); await load(); } catch (e: any) { toast(e.message, 'error'); }
}

// 桌面端：让「登录会话」与「基本信息」等高，「最近活动」与「修改密码 + MFA」底部对齐
const accountCard = ref<HTMLElement | null>(null);
const stackEl = ref<HTMLElement | null>(null);
const topH = ref(0);
const bottomH = ref(0);
const isWide = ref(window.matchMedia('(min-width: 901px)').matches);
let heightObserver: ResizeObserver | null = null;
function measureProfileHeights() {
  isWide.value = window.matchMedia('(min-width: 901px)').matches;
  topH.value = accountCard.value?.getBoundingClientRect().height || 0;
  bottomH.value = stackEl.value?.getBoundingClientRect().height || 0;
}
onMounted(() => {
  load(); loadMfa();
  measureProfileHeights();
  heightObserver = new ResizeObserver(measureProfileHeights);
  if (accountCard.value) heightObserver.observe(accountCard.value);
  if (stackEl.value) heightObserver.observe(stackEl.value);
  window.addEventListener('resize', measureProfileHeights);
});
onBeforeUnmount(() => {
  heightObserver?.disconnect();
  window.removeEventListener('resize', measureProfileHeights);
});
</script>

<template>
  <div class="page">
    <div class="page-head"><div><h1>{{ t('profile.title') }}</h1><p>{{ t('profile.subtitle') }}</p></div></div>

    <div class="card pad mb-16">
      <div class="row wrap" style="gap:16px">
        <Avatar :name="profile.user?.displayName || '?'" :color="info.avatarColor" :src="profile.user?.avatar" size="lg" />
        <div style="flex:1;min-width:0">
          <div class="row" style="gap:9px"><h2 style="font-size:19px;font-weight:730">{{ profile.user?.displayName }}</h2><span class="badge accent">{{ profile.user?.role === 'admin' ? t('c.admin') : t('c.member') }}</span></div>
          <div class="dim fs-12 mt-8">@{{ profile.user?.username }} · {{ profile.user?.email || '—' }}</div>
        </div>
        <div class="row wrap" style="gap:6px">
          <span class="fs-12 dim">{{ t('c.color') }}</span>
          <button v-for="c in ACCENTS.map(a => a.value)" :key="c" class="color-dot" :class="{ active: info.avatarColor === c }" :style="{ background: c }" @click="info.avatarColor = c" />
        </div>
      </div>
    </div>

    <div class="grid g2 profile-grid">
      <div ref="accountCard" class="card profile-source">
        <div class="card-head"><h3>{{ t('profile.account') }}</h3><Icon name="user" :size="16" class="dim" /></div>
        <div class="card-body">
          <input ref="avatarEl" type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none" @change="pickAvatar" />
          <div class="avatar-field" style="margin-bottom:16px">
            <Avatar :name="profile.user?.displayName || '?'" :color="info.avatarColor" :src="profile.user?.avatar" size="lg" />
            <div style="min-width:0">
              <div class="field-label" style="margin-bottom:6px">{{ t('profile.avatar') }}</div>
              <div class="avatar-field-actions">
                <button class="btn sm soft" :disabled="savingAvatar" @click="avatarEl?.click()"><Icon name="upload" :size="13" /> {{ t('profile.uploadAvatar') }}</button>
                <button v-if="profile.user?.avatar" class="btn sm ghost" :disabled="savingAvatar" @click="removeAvatar"><Icon name="trash" :size="13" /> {{ t('profile.removeAvatar') }}</button>
              </div>
              <div class="avatar-field-hint">{{ t('profile.avatarHint') }}</div>
            </div>
          </div>
          <div class="form-grid">
            <div class="field full"><label class="field-label">{{ t('auth.displayName') }}</label><input v-model="info.displayName" class="input" /></div>
            <div class="field full"><label class="field-label">{{ t('auth.email') }}</label><input v-model="info.email" class="input" type="email" /></div>
            <div class="field full"><label class="field-label">{{ t('auth.username') }}</label><input :value="profile.user?.username" class="input" disabled /></div>
          </div>
          <div class="kv mt-8"><span>{{ t('profile.memberSince') }}</span><b>{{ formatDate(profile.user?.createdAt, true) }}</b></div>
          <div class="kv"><span>{{ t('profile.lastLogin') }}</span><b>{{ profile.user?.lastLoginAt ? formatDate(profile.user.lastLoginAt, true) : t('c.never') }}</b></div>
          <button class="btn primary mt-16" :disabled="savingInfo" @click="saveInfo"><Icon name="save" /> {{ t('c.save') }}</button>
        </div>
      </div>

      <div class="card card-scroll" :style="isWide && topH ? 'height:' + topH + 'px' : undefined">
        <div class="card-head"><h3>{{ t('profile.sessions') }}</h3><span class="badge">{{ profile.sessions?.length || 0 }}</span><button class="btn sm soft" @click="revokeOthers">{{ t('profile.revokeOthers') }}</button></div>
        <div class="card-body" style="padding-top:6px;padding-bottom:6px">
          <EmptyState v-if="!profile.sessions?.length" icon="smartphone" :title="t('profile.noSessions')" />
          <div v-for="s in profile.sessions" :key="s.id" class="list-row">
            <div class="ledger-icon"><Icon name="laptop" /></div>
            <div class="lr-main"><div class="lr-title">{{ s.ua.slice(0, 40) || t('c.unknown') }}</div><div class="lr-sub">{{ s.ip }} · {{ formatDate(s.createdAt, true) }}</div></div>
            <span v-if="isCurrent(s)" class="badge success">{{ t('profile.current') }}</span>
            <button v-else class="btn sm danger" @click="revoke(s.id)">{{ t('profile.revoke') }}</button>
          </div>
        </div>
      </div>

      <div ref="stackEl" class="profile-stack profile-source">
        <div class="card">
          <div class="card-head"><h3>{{ t('profile.changePwd') }}</h3><Icon name="lock" :size="16" class="dim" /></div>
          <div class="card-body">
            <div class="col">
              <div class="field"><label class="field-label">{{ t('profile.oldPwd') }}</label><input v-model="pwd.oldPassword" class="input" type="password" autocomplete="current-password" /></div>
              <div class="field"><label class="field-label">{{ t('profile.newPwd') }}</label><input v-model="pwd.newPassword" class="input" type="password" autocomplete="new-password" /></div>
              <div class="field"><label class="field-label">{{ t('profile.confirmPwd') }}</label><input v-model="pwd.confirm" class="input" type="password" autocomplete="new-password" /></div>
            </div>
            <div v-if="session.settings && session.settings.escrowEnabled === false" class="callout danger mt-16"><Icon name="alert" /><span>{{ t('profile.escrowOff') }}</span></div>
            <div class="callout mt-16"><Icon name="info" /><span>{{ t('profile.pwdHint') }}</span></div>
            <button class="btn primary mt-16" :disabled="savingPwd || !pwd.oldPassword || !pwd.newPassword" @click="changePwd"><Icon name="shieldCheck" /> {{ t('profile.changePwd') }}</button>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3><Icon name="shieldCheck" /> {{ t('profile.mfa') }}</h3><span class="badge" :class="profile.user?.mfaEnabled ? 'success' : 'dim'">{{ profile.user?.mfaEnabled ? t('profile.mfaEnabled') : t('profile.mfaSetup') }}</span></div>
          <div class="card-body">
            <p class="sub">{{ t('profile.mfaHint') }}</p>
            <div v-if="profile.user?.mfaEnabled">
              <div class="field"><label class="field-label">{{ t('auth.mfaCode') }}</label><input v-model="mfaCode" class="input" inputmode="numeric" :placeholder="t('auth.mfaCode')" /></div>
              <button class="btn warn mt-12" :disabled="!mfaCode" @click="disableMfa"><Icon name="lock" /> {{ t('profile.mfaDisable') }}</button>
            </div>
            <div v-else>
              <button class="btn primary" @click="loadMfa" v-if="!mfaSetup || !mfaSetup.secret"><Icon name="shieldCheck" /> {{ t('profile.mfaSetup') }}</button>
              <template v-else>
                <div class="field"><label class="field-label">{{ t('profile.mfaSecret') }}</label><input :value="mfaSetup.secret" class="input mono" readonly /></div>
                <p class="dim" style="margin:6px 0 10px">{{ t('profile.mfaUriHint') }}</p>
                <div class="field"><label class="field-label">{{ t('auth.mfaCode') }}</label><input v-model="mfaCode" class="input" inputmode="numeric" :placeholder="t('auth.mfaCode')" /></div>
                <button class="btn primary mt-12" :disabled="!mfaCode" @click="enableMfa"><Icon name="shieldCheck" /> {{ t('profile.mfaEnable') }}</button>
              </template>
            </div>
          </div>
        </div>
      </div>

      <div class="card card-scroll" :style="isWide && bottomH ? 'height:' + bottomH + 'px' : undefined">
        <div class="card-head"><h3>{{ t('profile.activity') }}</h3><span class="badge">{{ profile.activity?.length || 0 }}</span><Icon name="activity" :size="16" class="dim" /></div>
        <div class="card-body">
          <EmptyState v-if="!profile.activity?.length" icon="activity" :title="t('c.empty')" />
          <div v-else class="timeline">
            <div v-for="a in (profile.activity as AuditItem[])" :key="a.id" class="timeline-item">
              <div class="ti-title">{{ actionLabel(a.action) }}</div>
              <div class="ti-sub">{{ [auditDetailText(a), relativeTime(a.createdAt)].filter(Boolean).join(' · ') }}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
