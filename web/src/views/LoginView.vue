<script setup lang="ts">
import { ref, computed, reactive, onMounted, onUnmounted } from 'vue';
import Icon from '../components/Icon.vue';
import AppearancePopover from '../components/AppearancePopover.vue';
import BrandLogo from '../components/BrandLogo.vue';
import { api, setServerUrl, getServerUrl, isServerPinned, normalizeServerUrl } from '../api';
import { session, ui, signIn, mfaVerify, setTheme, setLang, toast, refreshMeta, go, META_EVENT, applyAuthResult, resetForServerChange } from '../state';
import { t, LOCALE_META } from '../locales';
import { bioStatus, unlockWithBio, isBioSupported, isHarmonyBio, bioErrorText, enrollBio, hasAnyBioBinding, loadBioDevice, bioBridgeAlive, bioAutoEnrollSkipped, skipBioAutoEnroll, BioError, type BioStage } from '../desktopBio';
import { getServerHistory, rememberServer, forgetServer } from '../utils/serverHistory';

const isTauri = typeof window !== 'undefined' && (('__TAURI_INTERNALS__' in window) || '__TAURI__' in window);
const isBioClient = isBioSupported();
const bioUnlockText = computed(() => t(isHarmonyBio() ? 'bio.unlockHarmony' : 'bio.unlock'));

const username = ref('');
const password = ref('');
const showPwd = ref(false);
const pwdReadonly = ref(true);
const error = ref('');
const mode = ref<'login' | 'register'>('login');
const showAdvanced = ref(false);
const showAppearance = ref(false);
const server = ref(getServerUrl());
// 飞牛网关下地址由宿主决定，界面只读并说明，避免「改了地址没反应」的误解
const serverPinned = ref(isServerPinned());
// 服务器地址历史：只收录成功登录过的地址，可在输入框内展开选择
const serverHistory = ref<string[]>(getServerHistory());
const historyOpen = ref(false);
const reg = reactive({ displayName: '', email: '', confirm: '' });
const themeIcon = computed(() => ui.theme === 'light' ? 'sun' : ui.theme === 'dark' ? 'moon' : 'system');

const captcha = ref<{ id: string; svg: string } | null>(null);
const captchaCode = ref('');
const mfaToken = ref('');
// MFA 登录时保留一次性密码，等二步验证通过后再为新服务器注册生物解锁
const pendingPwd = ref('');
const mfaCode = ref('');

const bio = reactive({ available: false, enrolled: false, username: '', otherServer: false, bridgeAlive: true });
const bioBusy = ref(false);

/* ---------- 连接 / 验证进度：让每一步都有反馈，而不是一个静止的转圈 ---------- */
type LoginStage = 'connect' | 'verify' | 'finish' | 'signin';
const progress = ref<{ stage: LoginStage; at: number } | null>(null);
const elapsed = ref(0);
const errorCode = ref('');
const lastAction = ref<'password' | 'bio' | 'mfa' | ''>('');
let progressTimer: number | undefined;
let controller: AbortController | null = null;

const progressTitle = computed(() => {
  switch (progress.value?.stage) {
    case 'connect': return t('auth.connecting');
    case 'verify': return t('bio.waitingVerify');
    case 'finish': return t('bio.finishing');
    default: return t('auth.signingIn');
  }
});
const progressHint = computed(() => {
  const base = progress.value?.stage === 'verify' ? t('bio.noDialogHint') : t('auth.waitingHint');
  return elapsed.value >= 10 ? `${base} · ${t('auth.stillWaiting')}` : base;
});
const isConnectionError = computed(() => errorCode.value === 'network' || errorCode.value === 'timeout');

function begin(stage: LoginStage): AbortController {
  controller?.abort();
  const c = new AbortController();
  controller = c;
  progress.value = { stage, at: Date.now() };
  elapsed.value = 0;
  if (progressTimer !== undefined) window.clearInterval(progressTimer);
  progressTimer = window.setInterval(() => {
    if (progress.value) elapsed.value = Math.floor((Date.now() - progress.value.at) / 1000);
  }, 500);
  return c;
}
function endProgress(c?: AbortController | null) {
  if (c && controller !== c) return;
  if (progressTimer !== undefined) window.clearInterval(progressTimer);
  progressTimer = undefined;
  progress.value = null;
  controller = null;
}
function cancelOperation() {
  controller?.abort();
  error.value = t('auth.cancelled');
  errorCode.value = 'cancelled';
  endProgress(controller);
}
function setStage(stage: BioStage) {
  if (progress.value && progress.value.stage !== stage) progress.value = { ...progress.value, stage };
}
function retry() {
  if (lastAction.value === 'bio') onBioUnlock();
  else if (lastAction.value === 'mfa') submitMfa();
  else submit();
}

async function onBioUnlock() {
  error.value = '';
  errorCode.value = '';
  lastAction.value = 'bio';
  const op = begin('connect');
  bioBusy.value = true;
  try {
    await applyServer();
    const res = await unlockWithBio({ signal: op.signal, onStage: setStage });
    applyAuthResult(res);
    serverHistory.value = rememberServer(server.value);
    password.value = '';
  } catch (e: any) {
    errorCode.value = e?.code || '';
    error.value = bioErrorText(e) || e?.message || t('c.error');
  } finally {
    bioBusy.value = false;
    endProgress(op);
  }
}

async function refreshBioStatus() {
  if (!isBioClient) return;
  try { Object.assign(bio, await bioStatus()); } catch { /* noop */ }
}

/**
 * 应用服务器地址：
 * - 地址真的变了才处理，避免每次提交都清空缓存；
 * - 清掉上一台服务器的令牌 / 用户 / 站点信息，否则新地址会继承旧服务器的登录态与站点名，
 *   看起来就像「换了地址还是同一台服务器」；
 * - 立刻按新地址重新拉 /api/meta，站点名、注册开关、验证码等才是新服务器的。
 */
async function applyServer() {
  if (serverPinned.value) return;
  const next = normalizeServerUrl(server.value);
  const prev = getServerUrl();
  server.value = next;
  // 留空表示回退到默认/站点地址，同样需要按「地址变了」处理
  if (next === prev) return;
  setServerUrl(next);
  resetForServerChange();
  captcha.value = null;
  captchaCode.value = '';
  // 站点信息不阻塞登录：新服务器慢或不可达时，登录/生物解锁要能立刻进行，
  // 否则会卡在「验证成功但界面没反应」。
  refreshMeta(true).catch(() => { /* 取不到站点信息时用默认值 */ });
  await refreshBioStatus();
}
async function pickServer(url: string) {
  server.value = url;
  historyOpen.value = false;
  await applyServer();
}
function dropServer(url: string) {
  serverHistory.value = forgetServer(url);
  if (!serverHistory.value.length) historyOpen.value = false;
}
async function fetchCaptcha() {
  try { captcha.value = await api<{ id: string; svg: string }>('/api/auth/captcha', { timeoutMs: 10000 }); } catch { /* noop */ }
}
async function submit() {
  error.value = '';
  errorCode.value = '';
  if (!username.value.trim() || !password.value) { error.value = t('c.required'); return; }
  if (mode.value === 'register' && reg.confirm !== password.value) { error.value = t('profile.pwdMismatch'); return; }
  lastAction.value = 'password';
  const op = begin('connect');
  try {
    await applyServer();
    if (mode.value === 'register') {
      await api('/api/auth/register', { method: 'POST', body: { username: username.value, password: password.value, displayName: reg.displayName, email: reg.email }, signal: op.signal, timeoutMs: 15000 });
      toast(t('c.created'));
      mode.value = 'login';
    }
    const res: any = await signIn(username.value.trim(), password.value, captcha.value ? { id: captcha.value.id, code: captchaCode.value } : undefined, op.signal);
    const usedPwd = password.value;
    // 凭据已被服务端接受（含待 MFA 校验）即视为「成功连接」，记入历史
    serverHistory.value = rememberServer(server.value);
    // 提交成功后立刻清空密码，避免浏览器/密码管理器在表单停留期间保存凭据
    password.value = '';
    reg.confirm = '';
    pwdReadonly.value = true;
    if (res && res.mfaRequired) { pendingPwd.value = usedPwd; mfaToken.value = res.mfaToken; error.value = ''; captcha.value = null; captchaCode.value = ''; return; }
    if (res && res.passwordExpired) { toast(t('auth.pwdExpired'), 'info'); go('user', 'profile'); return; }
    // 本机启用过生物解锁的话，顺手为这台新服务器注册一次（失败/取消都不影响登录）
    autoEnrollBio(username.value.trim(), usedPwd);
  } catch (e: any) {
    errorCode.value = e?.code || '';
    error.value = e.message || t('c.error');
    if (/验证码|captcha/i.test(error.value)) fetchCaptcha();
  } finally {
    endProgress(op);
  }
}
async function submitMfa() {
  error.value = '';
  errorCode.value = '';
  if (!mfaCode.value) { error.value = t('c.required'); return; }
  lastAction.value = 'mfa';
  const op = begin('connect');
  try {
    await mfaVerify(mfaToken.value, mfaCode.value, op.signal);
    // 开了二次验证的账号，登录真正完成后再补做自动注册
    autoEnrollBio(session.user?.username || username.value, pendingPwd.value);
    pendingPwd.value = '';
  } catch (e: any) {
    errorCode.value = e?.code || '';
    error.value = e.message || t('c.error');
  } finally {
    endProgress(op);
  }
}

/**
 * 方案 A：本机只要在一台服务器上启用过生物解锁，之后登录其他服务器时自动注册，
 * 用户不必再去设置页手动开一次。前提是本机已有绑定、当前服务器还没有。
 */
function autoEnrollBio(user: string, pass: string) {
  if (!isBioClient || !pass || !hasAnyBioBinding() || loadBioDevice()) return;
  if (!bioBridgeAlive() || bioAutoEnrollSkipped()) return;
  enrollBio(user, pass)
    .then(() => { toast(t('bio.enrolledServer')); refreshBioStatus(); })
    .catch((e: any) => {
      // 用户取消系统验证、或该服务器不支持设备凭据时记住不再打扰；
      // 桥未就绪属于临时故障，下次启动再试
      if (!(e instanceof BioError) || e.code !== 'bridge') skipBioAutoEnroll();
    });
}

function syncRegistrationState() {
  // 连接失败时无法确认注册开关，保持当前状态，避免误报「管理员已关闭自助注册」
  if (mode.value === 'register' && session.metaOk && !canRegister.value) { mode.value = 'login'; error.value = t('auth.registerOff'); }
}
function onVisibility() { if (document.visibilityState === 'visible' && !session.user) refreshMeta(); }
onMounted(() => {
  if (!session.meta) refreshMeta();
  refreshBioStatus();
  window.addEventListener('focus', onVisibility);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener(META_EVENT, syncRegistrationState);
});
onUnmounted(() => {
  window.removeEventListener('focus', onVisibility);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener(META_EVENT, syncRegistrationState);
  if (progressTimer !== undefined) window.clearInterval(progressTimer);
  controller?.abort();
});
function cycleTheme() { setTheme(ui.theme === 'light' ? 'dark' : ui.theme === 'dark' ? 'system' : 'light'); }
// 主题设置菜单：Teleport 到 body，按按钮位置 fixed 定位，脱离顶栏 Backdrop Root，修复背景透明
const appearanceBtn = ref<HTMLElement | null>(null);
const appearancePos = ref({ top: 0, right: 0 });
function toggleAppearance() {
  showAppearance.value = !showAppearance.value;
  if (showAppearance.value && appearanceBtn.value) {
    const r = appearanceBtn.value.getBoundingClientRect();
    appearancePos.value = { top: Math.round(r.bottom + 10), right: Math.round(window.innerWidth - r.right) };
  }
}
function cycleLang() {
  const order = Object.keys(LOCALE_META);
  const next = order[(order.indexOf(ui.lang) + 1) % order.length];
  setLang(next); showAppearance.value = false;
}
const features = [
  { icon: 'key', key: 'nav.vault' }, { icon: 'wallet', key: 'nav.ledger' },
  { icon: 'note', key: 'nav.notes' }, { icon: 'shieldCheck', key: 'set.security' }
];
const canRegister = computed(() => session.metaOk && !!session.meta?.allowRegistration);
</script>

<template>
  <div class="login-page">
    <section class="login-hero">
      <div class="hero-brand"><div class="brand-mark"><BrandLogo :size="36" :round="11" /></div><span>{{ session.meta?.siteName || '龙密记' }}</span></div>
      <div class="hero-content">
        <h1>{{ session.meta?.siteHeadline || t('app.tagline') }}</h1>
        <p>{{ session.meta?.siteSubtitle || t('set.aboutText') }}</p>
        <div class="hero-features">
          <div v-for="f in features" :key="f.key" class="hero-feature"><Icon :name="f.icon" /> {{ t(f.key) }}</div>
        </div>
      </div>
      <div class="hero-foot">© 2026 Long Password Note · {{ t('auth.footer') }}</div>
    </section>

    <section class="login-panel" :class="{ 'appearance-open': showAppearance }">
      <div class="login-box">
        <div v-if="!isTauri" class="login-topbar" style="position:relative" @click.stop>
          <button class="icon-btn" :title="t('top.theme')" @click="cycleTheme"><Icon :name="themeIcon" /></button>
          <button ref="appearanceBtn" class="icon-btn" :class="{ active: showAppearance }" @click="toggleAppearance"><Icon name="palette" /></button>
          <button class="btn sm" style="height:36px" @click="cycleLang">
            <Icon name="languages" /> {{ LOCALE_META[ui.lang]?.short || '简' }}
          </button>
          <AppearancePopover v-if="showAppearance" compact :pos="appearancePos" @close="showAppearance = false" />
        </div>

        <h2>{{ mode === 'login' ? t('auth.title') : t('auth.createAccount') }}</h2>
        <p class="sub">{{ mode === 'login' ? t('auth.subtitle') : t('sy.registrationHint') }}</p>

        <form class="login-form" autocomplete="off" @submit.prevent="mfaToken ? submitMfa() : submit()">
          <div v-if="error" class="login-alert">
            <div><Icon name="alert" :size="14" style="vertical-align:-2px;margin-right:5px" />{{ error }}</div>
            <div v-if="isConnectionError" class="la-hint">{{ t('auth.connectFailedHint') }}</div>
            <div v-if="isConnectionError" class="la-actions">
              <button type="button" class="btn sm" @click="retry"><Icon name="refresh" :size="13" /> {{ t('auth.retry') }}</button>
              <button v-if="!serverPinned" type="button" class="btn sm ghost" @click="showAdvanced = true"><Icon name="server" :size="13" /> {{ t('auth.checkServer') }}</button>
            </div>
          </div>

          <div v-if="progress" class="login-progress" role="status" aria-live="polite">
            <span class="lp-spinner"><Icon name="loader" :size="18" class="spin" /></span>
            <div class="lp-main">
              <b>{{ progressTitle }}</b>
              <span>{{ progressHint }}<template v-if="elapsed >= 3"> · {{ t('auth.elapsed', { s: elapsed }) }}</template></span>
            </div>
            <button type="button" class="btn ghost sm" @click="cancelOperation">{{ t('c.cancel') }}</button>
            <i class="lp-bar"><i /></i>
          </div>

          <template v-if="!mfaToken">
            <div class="field">
              <label class="field-label">{{ t('auth.username') }}</label>
              <div class="input-icon"><Icon name="user" /><input v-model="username" class="input" autocomplete="new-password" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore :placeholder="t('auth.username')" /></div>
            </div>
            <div v-if="mode === 'register'" class="field">
              <label class="field-label">{{ t('auth.displayName') }} <span class="dim">{{ t('c.optional') }}</span></label>
              <input v-model="reg.displayName" class="input" :placeholder="t('auth.displayName')" />
            </div>
            <div v-if="mode === 'register'" class="field">
              <label class="field-label">{{ t('auth.email') }} <span class="dim">{{ t('c.optional') }}</span></label>
              <input v-model="reg.email" class="input" type="email" :placeholder="t('auth.email')" />
            </div>
            <div class="field">
              <label class="field-label">{{ t('auth.password') }}</label>
              <div class="input-icon">
                <Icon name="lock" />
                <input v-model="password" class="input" :type="showPwd ? 'text' : 'password'" autocomplete="new-password" :readonly="pwdReadonly" data-lpignore="true" data-1p-ignore data-bwignore @focus="pwdReadonly = false" :placeholder="t('auth.password')" />
                <button type="button" class="icon-btn input-suffix" @click="showPwd = !showPwd"><Icon :name="showPwd ? 'eyeOff' : 'eye'" :size="16" /></button>
              </div>
            </div>
            <div v-if="captcha" class="field">
              <label class="field-label">{{ t('auth.captcha') }}</label>
              <div class="row" style="gap:10px;align-items:center">
                <span class="captcha-img" v-html="captcha.svg"></span>
                <input v-model="captchaCode" class="input" style="flex:1;min-width:0" :placeholder="t('auth.captcha')" />
              </div>
            </div>
            <div v-if="mode === 'register'" class="field">
              <label class="field-label">{{ t('profile.confirmPwd') }}</label>
              <input v-model="reg.confirm" class="input" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore data-bwignore :placeholder="t('profile.confirmPwd')" />
            </div>

            <button type="button" class="btn ghost sm" style="align-self:flex-start;padding-left:0" @click="showAdvanced = !showAdvanced">
              <Icon :name="showAdvanced ? 'chevronDown' : 'chevronRight'" :size="14" /> {{ t('auth.server') }}
            </button>
            <div v-if="showAdvanced" class="field">
              <div class="input-affix">
                <input v-model="server" class="input" autocomplete="off" spellcheck="false" :disabled="serverPinned"
                  :placeholder="t('set.serverPlaceholder')" @change="applyServer" />
                <button v-if="serverHistory.length && !serverPinned" type="button" class="affix-btn" :class="{ active: historyOpen }"
                  :title="t('auth.serverHistory')" :aria-label="t('auth.serverHistory')" :aria-expanded="historyOpen" @click="historyOpen = !historyOpen">
                  <Icon name="clock" :size="16" />
                </button>
              </div>
              <div v-if="historyOpen && serverHistory.length && !serverPinned" class="server-history-list">
                <div class="sh-title">{{ t('auth.serverHistory') }}</div>
                <div v-for="s in serverHistory" :key="s" class="server-history-row">
                  <button type="button" class="sh-item" :title="s" @click="pickServer(s)">
                    <Icon name="server" :size="13" /><span class="sh-url">{{ s }}</span>
                  </button>
                  <button type="button" class="icon-btn sm" :title="t('c.delete')" @click="dropServer(s)"><Icon name="x" :size="14" /></button>
                </div>
              </div>
              <span class="field-hint">{{ serverPinned ? t('auth.serverPinned') : t('auth.serverHint') }}</span>
            </div>

            <button class="btn primary lg block mt-8" type="submit" :disabled="session.busy">
              <Icon v-if="session.busy" name="loader" class="spin" /> {{ session.busy ? t('auth.signingIn') : (mode === 'login' ? t('auth.signIn') : t('auth.createAccount')) }}
            </button>
            <template v-if="isBioClient && bio.enrolled && mode === 'login'">
              <button type="button" class="btn soft lg block mt-8" :disabled="bioBusy || session.busy" @click="onBioUnlock">
                <Icon :name="bioBusy ? 'loader' : 'shieldCheck'" :class="{ spin: bioBusy }" /> {{ bioBusy ? progressTitle : bioUnlockText }}
              </button>
              <div class="dim fs-12" style="margin-top:6px;text-align:center">{{ t('bio.account') }}：{{ bio.username }}</div>
            </template>
            <!-- 生物绑定属于另一台服务器：不显示解锁入口，改为说明如何重新启用 -->
            <div v-else-if="isBioClient && bio.otherServer && mode === 'login'" class="bio-note">{{ t('bio.otherServer') }}</div>
          </template>

          <template v-else>
            <p class="sub">{{ t('auth.mfaPrompt') }}</p>
            <div class="field">
              <label class="field-label">{{ t('auth.mfaCode') }}</label>
              <input v-model="mfaCode" class="input" inputmode="numeric" autocomplete="one-time-code" :placeholder="t('auth.mfaCode')" />
            </div>
            <button class="btn primary lg block mt-8" type="submit" :disabled="session.busy">
              <Icon v-if="session.busy" name="loader" class="spin" /> {{ t('auth.verify') }}
            </button>
          </template>
        </form>

        <div v-if="!mfaToken && mode === 'login' && canRegister" class="login-switch">
          <span>{{ t('auth.noAccount') }}</span>
          <button type="button" class="btn soft sm" @click="mode = 'register'; error = ''">{{ t('auth.register') }}</button>
        </div>

        <div class="login-foot">
          <button v-if="canRegister && mode === 'register'" type="button" class="btn ghost sm" @click="mode = 'login'; error = ''">{{ t('auth.back') }}</button>
          <div v-else-if="session.metaOk && !canRegister" class="dim" style="margin-bottom:8px">{{ t('auth.registerOff') }}</div>
          <div>{{ t('auth.footer') }} · {{ t('app.version') }} {{ session.meta?.version }}</div>
        </div>
      </div>
    </section>
  </div>
</template>
