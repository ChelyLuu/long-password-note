import { t } from './locales';

const TOKEN_KEY = 'aegis.token';
const SERVER_KEY = 'aegis.server';

// 登录令牌只保存在当前页面实例的内存中：每次打开 / 刷新页面都必须重新输入密码。
// 旧版本把 token 写进 localStorage，bootstrap() 会用它静默恢复会话，
// 导致访问 http://<NAS-IP>:8787 时跳过登录页、直接进入上次的管理后台页面。
let memoryToken = '';
// 清理旧版本遗留的持久化令牌，避免 Service Worker 缓存的旧脚本仍能免密恢复会话
try { localStorage.removeItem(TOKEN_KEY); } catch { /* 隐私模式下可能不可用 */ }

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getToken(): string { return memoryToken; }
export function setToken(value: string) { memoryToken = value || ''; }

// 页面关闭 / 刷新 / 进入 BFCache 时立刻吊销服务端会话。
// 即使有人记下了旧令牌，也无法在下次访问时继续使用它绕过登录。
window.addEventListener('pagehide', () => {
  const token = getToken();
  if (!token) return;
  setToken('');
  try {
    fetch(apiUrl('/api/auth/logout'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
      credentials: 'omit',
      keepalive: true
    }).catch(() => { /* 页面即将卸载，尽力而为 */ });
  } catch { /* noop */ }
});
const DEFAULT_SERVER = String(import.meta.env.VITE_DEFAULT_SERVER || '').replace(/\/+$/, '');
// 飞牛桌面 / 手机 App 经桌面网关挂载（/app/long-password-note/...），
// API 与静态资源都要带上该前缀；独立端口 / Tauri 下 pathname 无此前缀，回退默认值
function pageBase(): string {
  try {
    const m = /^\/app\/[^/]+/.exec(window.location.pathname);
    return m ? m[0] : '';
  } catch { return ''; }
}
/** 地址规范化：去空格、去末尾斜杠（写入 / 比较 / 展示统一走这里） */
export function normalizeServerUrl(value: unknown): string {
  return String(value ?? '').trim().replace(/\/+$/, '');
}
/**
 * 当前是否由飞牛 micro_app 网关托管地址。
 * 网关下页面本身就是这台 NAS 提供的，用户填写的地址会被忽略（改了不起作用），
 * 因此界面需要把地址框置为只读并给出说明，而不是让用户误以为可以切换。
 */
export function isServerPinned(): boolean {
  const injected = typeof window !== 'undefined' ? (window as any).__LPN_BASE__ : '';
  return typeof injected === 'string' && injected !== '';
}
/** 用户显式填写并保存的地址（未填返回空串） */
export function getStoredServerUrl(): string {
  try { return normalizeServerUrl(localStorage.getItem(SERVER_KEY) || ''); } catch { return ''; }
}
export function getServerUrl(): string {
  // 飞牛 micro_app 网关下由后端在 index.html 注入 window.__LPN_BASE__，优先级最高。
  // WebView 里 location.pathname 可能不保留 /app/<应用名>/ 段，靠它猜前缀会打到飞牛主站，
  // 拿回 HTML 而非 JSON（表现为「服务器返回了非预期的响应格式」或 reading 'prefs'）。
  const injected = typeof window !== 'undefined' ? (window as any).__LPN_BASE__ : '';
  if (typeof injected === 'string' && injected) return normalizeServerUrl(injected);
  const stored = getStoredServerUrl();
  if (stored) return stored;
  return normalizeServerUrl(pageBase() || DEFAULT_SERVER);
}
/** 写入地址并返回规范化后的值，便于调用方判断是否真的发生了变化 */
export function setServerUrl(value: string): string {
  const v = normalizeServerUrl(value);
  try {
    if (v) localStorage.setItem(SERVER_KEY, v);
    else localStorage.removeItem(SERVER_KEY);
  } catch { /* 隐私模式可能不可用 */ }
  return v;
}

export function apiUrl(path: string): string {
  const base = getServerUrl();
  return `${base}${path.startsWith('/') ? path : '/' + path}`;
}

/** 请求是否与当前页面同源：飞牛网关/浏览器同源为 true，Tauri 桌面与移动端跨域为 false */
function isSameOrigin(url: string): boolean {
  try { return new URL(url, window.location.href).origin === window.location.origin; }
  catch { return false; }
}

export async function api<T = any>(path: string, options: { method?: string; body?: any; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  headers['X-LPN-Client'] = detectClient();
  let res: Response;
  // 登录/生物解锁等交互必须「有反应」：给请求设上限，并支持界面取消，避免一直转圈像卡死。
  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = options.timeoutMs || 0;
  const timer = timeoutMs > 0
    ? window.setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs)
    : undefined;
  const relayAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', relayAbort, { once: true });
  }
  try {
    res = await fetch(apiUrl(path), {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
      // 飞牛 micro_app 网关的 /api/* 依赖宿主会话 Cookie，仅同源（网关内）请求需要携带（include）。
      // 桌面 Tauri / 移动端是跨域访问自建服务，用 include 会触发 CORS 凭据校验
      // （要求 Allow-Credentials: true 且 Allow-Origin 为具体值，不能是 *），导致 fetch 直接失败。
      // 应用自身鉴权走 Authorization: Bearer，不依赖 Cookie，故跨域一律 omit。
      credentials: isSameOrigin(apiUrl(path)) ? 'include' : 'omit'
    });
  } catch (e: any) {
    if (timedOut) throw new ApiError(0, t('auth.connectTimeout'), 'timeout');
    if (options.signal?.aborted) throw new ApiError(0, t('auth.cancelled'), 'cancelled');
    throw new ApiError(0, `无法连接服务器：${e?.message || '网络异常'}`, 'network');
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
    options.signal?.removeEventListener('abort', relayAbort);
  }
  let data: any = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) {
    const msg = typeof data === 'string' ? data : (data?.error || `请求失败 (${res.status})`);
    const code = typeof data === 'object' ? (data?.code || 'error') : 'error';
    // 登录、启用生物解锁时的密码校验失败属于预期交互，不应触发全局「登录已失效」。
    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/device/enroll') window.dispatchEvent(new CustomEvent('aegis:unauthorized'));
    throw new ApiError(res.status, msg, code);
  }
  // 成功响应却不是 JSON（多半是请求没落到应用服务、被飞牛主站页面接管）：
  // 输出地址/状态/content-type/响应片段，便于定位，而不是把字符串当对象用
  if (typeof data === 'string') {
    console.error('[api] 非 JSON 响应', {
      url: apiUrl(path),
      status: res.status,
      contentType: res.headers.get('content-type'),
      preview: data.slice(0, 200)
    });
    // 飞牛统一网关对 /api/* 鉴权失败会返回纯文本 invalid token（HTTP 200），
    // 通常是飞牛会话 Cookie 缺失/失效（同源请求会携带，见上方 credentials 说明）。
    if (/invalid\s*token/i.test(data)) {
      throw new ApiError(0, '飞牛网关拒绝了请求（会话无效或已退出飞牛登录），请重新通过飞牛进入应用', 'gateway_auth');
    }
    throw new ApiError(0, '服务器返回了非预期的响应格式', 'bad_response');
  }
  if ((options.method || 'GET').toUpperCase() !== 'GET') {
    window.dispatchEvent(new CustomEvent('lpn:data-changed'));
  }
  return data as T;
}

export function detectClient(): string {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('harmony') || ua.includes('arkweb') || ua.includes('openharmony')) return 'harmonyos';
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad')) return 'ios';
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('windows')) return 'windows';
  if (ua.includes('linux')) return 'linux';
  return 'web';
}

export async function downloadBackup(id: string, name: string) {
  const res = await fetch(apiUrl(`/api/admin/backups/${id}/download`), { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new ApiError(res.status, '下载失败');
  const blob = await res.blob();
  saveBlob(blob, name);
}
export async function getSecretKey(): Promise<{ key: string; path: string }> {
  return api('/api/admin/secret-key');
}
export async function importSecretKey(key: string, discard = false) {
  return api('/api/admin/secret-key/import', { method: 'POST', body: { key, discard } });
}
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
