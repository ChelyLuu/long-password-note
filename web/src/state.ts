import { reactive, ref, watch, computed } from 'vue';
import { api, getToken, setToken, getServerUrl } from './api';
import { locale, setLocale, t } from './locales';
import { systemTheme } from './systemTheme';
import { syncHostTheme } from './harmonyInsets';
import { initPush, closePush, cancelAllNativeReminders, syncMyNativeReminders } from './push';
import type { Meta, User, Prefs, SystemSettings, NotificationItem, NotificationsPayload } from './types';

// 客户端真实版本号：由 Vite 构建期注入（__LPN_VERSION__），
// 各端（Web/桌面/鸿蒙）打包时从 release.json 读取，互不相同。
// 服务器版本号则来自 GET /api/meta 的 serverVersion 字段，单独存储。
export const clientVersion = __LPN_VERSION__;

export const ACCENTS = [
  { name: 'Indigo', value: '#6366f1' },
  { name: 'Ocean', value: '#0ea5e9' },
  { name: 'Emerald', value: '#10b981' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Rose', value: '#ec4899' },
  { name: 'Violet', value: '#8b5cf6' },
  { name: 'Coral', value: '#ef4444' },
  { name: 'Teal', value: '#14b8a6' }
];

const LS_UI = 'aegis.ui';

function loadUi(): any {
  try { return JSON.parse(localStorage.getItem(LS_UI) || '{}'); } catch { return {}; }
}
const cached = loadUi();
// 记录上一次生效的「站点级默认值」，用于区分当前外观值是「跟随站点」还是「用户自行改过」。
// 否则 applyAppearance() 首次就会把默认值写进 localStorage，
// 管理员之后在「系统设置 → 站点信息」里改的默认语言/主题/强调色会被本地缓存永久挡掉。
let siteDefaults = {
  theme: String(cached.siteDefaults?.theme || 'system'),
  accent: String(cached.siteDefaults?.accent || '#6366f1'),
  lang: String(cached.siteDefaults?.lang || '')
};
// 用户本次会话主动改过外观时，不再被站点默认值或登录返回的账号 prefs 覆盖
let localAppearanceOverride = false;

export const ui = reactive({
  theme: (cached.theme || 'system') as 'light' | 'dark' | 'system',
  accent: cached.accent || '#6366f1',
  lang: cached.lang || '',
  density: (cached.density || 'comfortable') as 'comfortable' | 'compact',
  // 界面质感：玻璃 / 纯色。仅本地持久化，不下发到服务端，避免影响其他客户端的默认外观
  glass: (cached.glass === 'off' ? 'off' : 'on') as 'on' | 'off',
  sidebarCollapsed: !!cached.sidebarCollapsed,
  mobileNav: false,
  appearanceOpen: false,
  searchOpen: false,
  toasts: [] as { id: number; text: string; type: string }[]
});

export const session = reactive({
  meta: null as Meta | null,
  // 站点信息是否来自真实服务端响应：连接失败时 meta 可能保留旧缓存或离线兜底值，
  // 不能据此展示「注册开关」等在线状态
  metaOk: false,
  user: null as User | null,
  settings: null as Partial<SystemSettings> | null,
  ready: false,
  locked: false,
  busy: false
});

export const isAdmin = () => session.user?.role === 'admin';

// 通知中心：长期保存与消除由服务端负责，前端只缓存未读数与最近列表
export const notifications = reactive({
  unread: 0, latest: [] as NotificationItem[], loaded: false
});

// 备忘提醒：由服务端 SSE 实时推送、仅存在于客户端的临时通知，不入服务端库，
// 也不被 refreshNotifications 的 45s 轮询覆盖。独立存储以保证角标/弹层能稳定累加。
export const reminders = reactive({
  items: [] as NotificationItem[]
});
export function addReminder(nt: NotificationItem) {
  if (reminders.items.some((x) => x.id === nt.id)) return;
  reminders.items.unshift(nt);
  if (reminders.items.length > 20) reminders.items.length = 20;
}
export function markReminderRead(id: string) {
  const i = reminders.items.findIndex((x) => x.id === id);
  if (i >= 0) reminders.items.splice(i, 1);
}
// 角标 = 服务端未读数 + 未达提醒数；弹层 = 未达提醒（置顶）+ 服务端最近列表
export const unreadReminders = computed(() => reminders.items.filter((r) => !r.readAt).length);
export const totalUnread = computed(() => notifications.unread + unreadReminders.value);
export const displayNotifications = computed(() => [...reminders.items, ...notifications.latest]);
let notifTimer: any = null;
export async function refreshNotifications() {
  if (!session.user) return;
  try {
    const [count, list] = await Promise.all([
      api<{ unread: number }>('/api/notifications/unread-count'),
      api<NotificationsPayload>('/api/notifications?limit=5')
    ]);
    notifications.unread = count.unread;
    notifications.latest = list.items;
    notifications.loaded = true;
  } catch { /* 离线时保留上次结果 */ }
}
export function startNotificationPolling() {
  if (notifTimer) clearInterval(notifTimer);
  notifTimer = setInterval(() => {
    if (session.user && document.visibilityState === 'visible') refreshNotifications();
  }, 45_000);
}
window.addEventListener('lpn:data-changed', () => { setTimeout(refreshNotifications, 150); });
window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshNotifications();
});

function hexToRgb(hex: string): [number, number, number] {
  const s = hex.replace('#', '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  const n = parseInt(full || '6366f1', 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(hex: string, target: number, ratio: number): string {
  const [r, g, b] = hexToRgb(hex);
  const c = (v: number) => Math.round(v + (target - v) * ratio).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
export function resolvedTheme(): 'light' | 'dark' {
  return ui.theme === 'system' ? systemTheme.value : ui.theme;
}
export function applyAppearance() {
  const root = document.documentElement;
  const theme = resolvedTheme();
  root.dataset.theme = theme;
  // 鸿蒙宿主：同步「用户选择的模式」而非解析结果，选「跟随系统」时原生必须回到 NOT_SET
  syncHostTheme(ui.theme);
  // 让原生控件、滚动条、表单与 UA 样式一同切换；飞牛 iframe 内尤其需要显式声明
  root.style.colorScheme = theme;
  root.dataset.systemTheme = systemTheme.value;
  root.dataset.density = ui.density;
  // 关闭玻璃质感时，tokens.css 里 [data-glass='off'] 会把三档材质全部换成实色
  root.dataset.glass = ui.glass;
  const accent = /^#[0-9a-fA-F]{6}$/.test(ui.accent) ? ui.accent : '#6366f1';
  const [r, g, b] = hexToRgb(accent);
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-rgb', `${r} ${g} ${b}`);
  root.style.setProperty('--accent-hover', mix(accent, 0, 0.14));
  root.style.setProperty('--accent-light', mix(accent, 255, 0.86));
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', accent);
  if (ui.lang) { setLocale(ui.lang); } else { document.documentElement.lang = locale.value; }
  try {
    localStorage.setItem(LS_UI, JSON.stringify({
      theme: ui.theme, accent: ui.accent, lang: ui.lang,
      density: ui.density, sidebarCollapsed: ui.sidebarCollapsed,
      glass: ui.glass,
      siteDefaults
    }));
  } catch { /* noop */ }
}

/** 把站点名称 / 副标题同步到浏览器标签与页面描述，让「站点信息」改动可见 */
export function applySiteMeta(meta: Meta | null) {
  if (!meta || typeof document === 'undefined') return;
  const name = meta.siteName || '龙密记';
  document.title = name;
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute('content', meta.siteSubtitle || name);
}

/** 仅在用户没有自行修改时，让外观跟随服务端新下发的站点默认值 */
export function applySiteDefaults(meta: Meta | null) {
  if (!meta) return;
  const next = {
    theme: String(meta.defaultTheme || 'system'),
    accent: String(meta.defaultAccent || '#6366f1'),
    lang: String(meta.defaultLang || 'zh-CN')
  };
  if (!localAppearanceOverride) {
    if (ui.theme === siteDefaults.theme) ui.theme = next.theme as 'light' | 'dark' | 'system';
    if (String(ui.accent).toLowerCase() === siteDefaults.accent.toLowerCase()) ui.accent = next.accent;
    if (!ui.lang || ui.lang === siteDefaults.lang) ui.lang = next.lang;
  }
  siteDefaults = next;
  applySiteMeta(meta);
  applyAppearance();
}
// 宿主主题（飞牛平台 / 浏览器系统）变化时，只有「跟随系统」需要重绘
watch(systemTheme, () => {
  document.documentElement.dataset.systemTheme = systemTheme.value;
  if (ui.theme === 'system') applyAppearance();
});

let prefTimer: any = null;
function syncPrefs() {
  clearTimeout(prefTimer);
  prefTimer = setTimeout(() => {
    if (!session.user) return;
    api('/api/prefs', {
      method: 'PUT',
      body: { theme: ui.theme, accent: ui.accent, lang: ui.lang, density: ui.density }
    }).catch(() => { /* 离线时以本地为准 */ });
  }, 600);
}
for (const key of ['theme', 'accent', 'lang', 'density'] as const) {
  watch(() => ui[key], () => { applyAppearance(); syncPrefs(); });
}
watch(() => ui.sidebarCollapsed, () => applyAppearance());

export function setTheme(v: 'light' | 'dark' | 'system') { ui.theme = v; localAppearanceOverride = true; }
export function setAccent(v: string) { ui.accent = v; localAppearanceOverride = true; }
export function setLang(v: string) { ui.lang = v; setLocale(v); localAppearanceOverride = true; }
export function setDensity(v: 'comfortable' | 'compact') { ui.density = v; localAppearanceOverride = true; }
export function setGlass(v: 'on' | 'off') { ui.glass = v; applyAppearance(); }

let toastId = 0;
export function toast(text: string, type: 'success' | 'error' | 'info' = 'success') {
  const id = ++toastId;
  ui.toasts.push({ id, text, type });
  setTimeout(() => { const i = ui.toasts.findIndex((x) => x.id === id); if (i >= 0) ui.toasts.splice(i, 1); }, 3200);
}
export const confirmState = reactive({
  open: false, title: '', message: '', danger: false, confirmText: '', resolve: null as ((v: boolean) => void) | null
});
export function confirm(title: string, message = '', danger = false, confirmText = ''): Promise<boolean> {
  confirmState.title = title;
  confirmState.message = message;
  confirmState.danger = danger;
  confirmState.confirmText = confirmText || t('c.confirm');
  confirmState.open = true;
  return new Promise((resolve) => { confirmState.resolve = resolve; });
}
export function resolveConfirm(v: boolean) {
  confirmState.open = false;
  confirmState.resolve?.(v);
  confirmState.resolve = null;
}

export const META_EVENT = 'lpn:meta';

let metaRequest: Promise<Meta | null> | null = null;
// force=true 用于管理员刚保存站点信息后，确保拿到的是保存后的 meta，而不是并发中的旧请求
export function refreshMeta(force = false): Promise<Meta | null> {
  if (metaRequest && !force) return metaRequest;
  const run = (async () => {
    try {
      const meta = await api<Meta>('/api/meta', { timeoutMs: 8000 });
      // 服务器返回的 version 是服务器版本，存进 serverVersion；
      // version 字段覆盖为客户端真实版本（__LPN_VERSION__，构建时注入），
      // 这样 session.meta.version 的语义统一为「客户端版本」，
      // session.meta.serverVersion 则是「服务器版本」。
      meta.serverVersion = meta.serverVersion || meta.version;
      meta.version = clientVersion;
      session.meta = meta;
      session.metaOk = true;
      // 站点名称、默认语言/主题/强调色随每次 meta 刷新生效（含管理员保存设置之后）
      applySiteDefaults(meta);
      window.dispatchEvent(new CustomEvent(META_EVENT, { detail: meta }));
      return meta;
    } catch { session.metaOk = false; return session.meta; }
  })().finally(() => { if (metaRequest === run) metaRequest = null; });
  metaRequest = run;
  return run;
}

/**
 * 切换服务器地址后清空「上一台服务器」的会话与站点缓存。
 * 令牌、当前用户、站点信息（站点名/注册开关/版本等）都是按服务器隔离的，
 * 残留任何一项都会让新地址看起来仍然连着旧服务器。
 */
export function resetForServerChange() {
  setToken('');
  session.user = null;
  session.settings = null;
  session.locked = false;
  session.meta = null;
  session.metaOk = false;
  metaRequest = null;
}

export async function bootstrap() {
  // 每次页面加载都从「未登录」开始，必须显式输入密码。
  // 不再调用 /api/auth/me 静默恢复会话；令牌本身也不持久化（见 api.ts）。
  session.user = null;
  session.settings = null;
  session.locked = false;
  // 双保险：即使外部代码写入了令牌，启动阶段也一律清除登录态。
  // 必须在下面的 await 之前清空——await 期间用户可能已经完成登录（切服务器 → 生物解锁）。
  setToken('');
  // 先标记就绪：/api/meta 可能因服务器不可达而长时间挂起，
  // 若 ready 一直为 false，App 会被「!ready」挡在登录页，
  // 即使随后指纹/密码登录成功也不会跳转（重启应用后才正常）。
  session.ready = true;
  // 未登录时把 URL 里残留的管理后台路由归一到用户首页，
  // 避免地址栏保留 #/admin/* 造成「直接跳到管理员页面」的观感。
  if (route.value.space === 'admin') go('user', 'home');

  const meta = await refreshMeta();
  if (!meta) {
    // meta 接口失败时的兜底：version 用客户端真实版本（__LPN_VERSION__），
    // serverVersion 拿不到留 undefined，等后续刷新再补
    session.meta = { app: 'LongPasswordNote', version: clientVersion, siteName: '龙密记', siteHeadline: '密码 · 笔记 · 记账，一处安心收纳', siteSubtitle: '', defaultLang: 'zh-CN', defaultTheme: 'system', defaultAccent: '#6366f1', allowRegistration: false, maintenance: false, sessionMinutes: 720, minPasswordLength: 8, demo: {} } as Meta;
    applySiteMeta(session.meta);
  }
  applyAppearance();
  // 站点信息可能比登录更晚返回：此时不能清掉刚建立的会话
  if (!session.user) setToken('');
}
// 浏览器 BFCache（后退/前进不重新执行脚本）恢复页面时，同样要求重新输入密码
window.addEventListener('pageshow', (e: PageTransitionEvent) => {
  if (!e.persisted) return;
  setToken('');
  session.user = null;
  session.settings = null;
  session.locked = false;
  go('user', 'home');
});
// 重新拉取当前用户信息（含最新 prefs），用于分组等由服务端自动维护的配置
export async function refreshUser(): Promise<User | null> {
  if (!getToken()) return null;
  const me = await api<{ user: User }>('/api/auth/me');
  session.user = me.user;
  return me.user;
}
function applyUserPrefs(prefs?: Prefs) {
  if (!prefs) return;
  if (prefs.theme) ui.theme = prefs.theme;
  if (prefs.accent) ui.accent = prefs.accent;
  if (prefs.lang) ui.lang = prefs.lang;
  if (prefs.density) ui.density = prefs.density;
  applyAppearance();
}

export async function signIn(username: string, password: string, captcha?: { id: string; code: string }, signal?: AbortSignal) {
  session.busy = true;
  try {
    const res: any = await api('/api/auth/login', {
      method: 'POST', body: { username, password, captchaId: captcha?.id, captcha: captcha?.code },
      signal, timeoutMs: 15000
    });
    if (res.mfaRequired) { session.busy = false; return res; }
    applyAuthResult(res);
    return res;
  } finally { session.busy = false; }
}
export function applyAuthResult(res: any) {
  // 登录响应必须包含 user；缺失时（如网关篡改导致 JSON 解析失败、res 退化为字符串）
  // 显式抛出可读错误，避免后续访问 res.user.prefs 抛 TypeError 被当作登录提示
  if (!res || !res.user) throw new Error(res?.message || '登录失败：服务器响应缺少用户信息');
  setToken(res.token);
  session.user = res.user;
  session.settings = res.settings;
  session.locked = false;
  // 登录页上临时选过「跟随系统」时，不能被账号里旧的 prefs 覆盖；
  // 恢复本地选择后立即写回账号，保证下次登录仍生效。
  const local = localAppearanceOverride
    ? { theme: ui.theme, accent: ui.accent, lang: ui.lang, density: ui.density }
    : null;
  applyUserPrefs(res.user.prefs);
  if (local) {
    ui.theme = local.theme;
    ui.accent = local.accent;
    ui.lang = local.lang;
    ui.density = local.density;
    applyAppearance();
    syncPrefs();
  }
  refreshNotifications();
  startNotificationPolling();
  initPush();
  // 登录即对账本机提醒（自有 + 被分享），不依赖用户先打开笔记页
  syncMyNativeReminders();
  // 管理员登录后默认进入服务器管理平台；普通用户按个人起始页偏好进入个人工作台
  if (res.user.role === 'admin') go('admin', 'overview');
  else go('user', res.user.prefs?.startPage || 'home');
}
export async function mfaVerify(mfaToken: string, code: string, signal?: AbortSignal) {
  session.busy = true;
  try {
    const res: any = await api('/api/auth/mfa/verify', { method: 'POST', body: { mfaToken, code }, signal, timeoutMs: 15000 });
    applyAuthResult(res);
    return res;
  } finally { session.busy = false; }
}
export async function signOut(locked = false) {
  try { if (getToken()) await api('/api/auth/logout', { method: 'POST' }); } catch { /* noop */ }
  setToken('');
  session.user = null;
  notifications.unread = 0;
  notifications.latest = [];
  notifications.loaded = false;
  closePush();
  cancelAllNativeReminders();
  if (notifTimer) clearInterval(notifTimer);
  session.locked = locked;
  ui.appearanceOpen = false;
  go('user', 'home');
}

export async function updatePrefs(patch: Partial<Prefs>) {
  const res = await api<{ prefs: Prefs }>('/api/prefs', { method: 'PUT', body: patch });
  if (session.user) session.user.prefs = res.prefs;
  return res.prefs;
}

export type Space = 'user' | 'admin';
export const route = ref<{ space: Space; page: string }>(parseHash());
function parseHash(): { space: Space; page: string } {
  const h = location.hash.replace(/^#\/?/, '');
  const [space, page] = h.split('/');
  return { space: space === 'admin' ? 'admin' : 'user', page: page || 'home' };
}
export function go(space: Space, page: string) {
  if (space === 'admin' && !isAdmin()) space = 'user';
  const hash = `#/${space}/${page}`;
  if (location.hash !== hash) location.hash = hash;
  else { route.value = { space, page }; }
  ui.mobileNav = false;
  ui.appearanceOpen = false;
  ui.searchOpen = false;
}
window.addEventListener('hashchange', () => { route.value = parseHash(); });

/**
 * 快速新建的跨页面待执行动作。
 * 顶部栏只负责「登记意图 + 跳转」，目标页面在自身挂载/数据就绪后再消费，
 * 避免固定延时派发事件时目标页面还没挂载、或账簿权限尚未加载导致弹窗被拒。
 */
export type QuickCreateType = 'vault' | 'ledger' | 'notes';
export const pendingCreate = ref<QuickCreateType | ''>('');

export function requestQuickCreate(type: QuickCreateType) {
  pendingCreate.value = type;
  go('user', type);
}

/** 取走待执行动作：只有当前页面类型匹配时才消费，避免误触发其他页面 */
export function consumeQuickCreate(type: QuickCreateType): boolean {
  if (pendingCreate.value !== type) return false;
  pendingCreate.value = '';
  return true;
}

export const PAGE_KEYS: Record<string, string> = {
  home: 'nav.home', vault: 'nav.vault', ledger: 'nav.ledger', notes: 'nav.notes',
  shares: 'nav.shares', friends: 'nav.friends', notifications: 'nav.notifications',
  profile: 'nav.profile', settings: 'nav.settings', overview: 'nav.overview',
  users: 'nav.users', audit: 'nav.audit', backup: 'nav.backup', system: 'nav.system'
};

let lastActivity = Date.now();
['click', 'keydown', 'mousemove', 'touchstart', 'scroll'].forEach((ev) => {
  window.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true });
});
setInterval(() => {
  if (!session.user) return;
  const mins = Number(session.user.prefs?.autoLock ?? 15);
  if (mins > 0 && Date.now() - lastActivity > mins * 60_000) {
    signOut(true);
    toast(t('toast.locked'), 'info');
  }
}, 20_000);

export const serverUrl = ref(getServerUrl());
