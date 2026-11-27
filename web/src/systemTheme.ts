import { ref } from 'vue';
import { TrimApp } from '@trimjs/web-app';
import { parseTheme, type SystemTheme } from './themeValue';

/**
 * 「跟随系统」的真实主题来源。
 *
 * 飞牛桌面端把应用装进 iframe（app/ui/config type=iframe），飞牛手机 App 则是顶层
 * Flutter WebView（UA 带 FNAppVer、window.flutter_inappwebview）。两者都不会把「飞牛
 * 深浅色」写进浏览器的 prefers-color-scheme：手机系统 + 飞牛都是深色时，WebView 里的
 * 媒体查询仍可能报 light，所以只靠 matchMedia 必然显示浅色。
 *
 * 主题信号优先级：
 *   1. ?theme=dark|light（排障 / 旧宿主手动指定）
 *   2. 飞牛宿主主题：直连 WebView 桥 getPlatformConfig / getAppMessage 的 nightMode，
 *      以及官方 SDK 的 getPlatformConfig() + os/theme 事件
 *   3. 同源父窗口 / 宿主注入的全局变量
 *   4. 上次成功读取的宿主主题缓存（避免飞牛 App 启动闪白）
 *   5. prefers-color-scheme（独立浏览器 / 以上都失败时）
 */
export type { SystemTheme } from './themeValue';

const HOST_THEME_KEY = 'aegis.hostTheme';
const isEmbedded = (() => {
  try { return window.parent !== window; } catch { return true; }
})();
type FnWebView = { callHandler: (name: string, ...args: unknown[]) => Promise<unknown> };
/** JS 桥可能晚于页面脚本注入，所以每次都重新取，不能缓存为常量 */
function fnWebView(): FnWebView | null {
  const w = window as any;
  const b = w.flutter_inappwebview || w.flutterInAppWebView || w.FlutterInAppWebView;
  return b && typeof b.callHandler === 'function' ? b as FnWebView : null;
}
/** 手机 App WebView 是顶层窗口，不能再用 window.parent !== window 判断「是否在宿主里」。
 *  飞牛鸿蒙版 App 的内嵌 WebView 不注入 flutter 桥，UA 通常含 FNOS / Fnnas / HarmonyOS，
 *  需单独识别，否则会被误判为独立浏览器而错过 postMessage 主题与宿主缓存。 */
/**
 * 「龙密记自有鸿蒙壳」只能用桥对象 LpnHarmonyBio 判定，不能用 UA。
 * 飞牛鸿蒙 App 的内嵌 WebView 同样是 ArkWeb、UA 也带 OpenHarmony，但它不是自有壳，
 * 必须继续走飞牛宿主链路（os/theme 桥 / postMessage / 5s 轮询）。按 UA 判定会把它
 * 误踢出宿主链路，系统与飞牛都切深色时仍只剩 prefers-color-scheme，表现为
 * 「跟随系统」不跟随（与 1.0.5 的同类问题一致）。
 *
 * 自有壳的 prefers-color-scheme 由原生 colorMode 决定（跟随系统时为 NOT_SET），
 * 会真实反映系统深浅色，因此它不需要读 aegis.hostTheme 残留缓存。
 */
const isHarmonyHost = (() => {
  try {
    return !!(window as any).LpnHarmonyBio;
  } catch { return false; }
})();
if (isHarmonyHost) {
  try { localStorage.removeItem(HOST_THEME_KEY); } catch { /* 忽略隐私模式 */ }
}

const FEINIU_UA = /FNAppVer|FNAppType|FNOS|Fnnas|fnnas/i;

function inHost(): boolean {
  if (isHarmonyHost) return false;
  const w = window as any;
  return isEmbedded || !!fnWebView() || !!w.Capacitor
    // HarmonyOS/OpenHarmony：飞牛鸿蒙 App 的 ArkWeb UA 标识，必须算宿主；
    // 自有鸿蒙壳已在上面被 isHarmonyHost 提前排除，不会被误判。
    || FEINIU_UA.test(navigator.userAgent)
    || /HarmonyOS|OpenHarmony/i.test(navigator.userAgent);
}
const media: MediaQueryList | null = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

function queryTheme(): SystemTheme | null {
  try {
    const v = new URLSearchParams(location.search).get('theme');
    return v === 'dark' || v === 'light' ? v : null;
  } catch { return null; }
}
function cachedHostTheme(): SystemTheme | null {
  // 只在「确实能证明是飞牛宿主」时才信缓存：纯 ArkWeb（鸿蒙浏览器等）没有飞牛桥，
  // 缓存可能是上次在飞牛 App 里留下的旧值，用它会让系统浅色时仍显示深色。
  if (!inHost() || (!isEmbedded && !fnWebView() && !FEINIU_UA.test(navigator.userAgent))) return null;
  try {
    const v = localStorage.getItem(HOST_THEME_KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch { return null; }
}
function parentDomTheme(): SystemTheme | null {
  if (!isEmbedded) return null;
  try {
    const el = window.parent.document.documentElement;
    for (const attr of ['data-theme', 'data-color-mode', 'data-bs-theme', 'theme', 'data-fn-theme']) {
      const found = parseTheme(el.getAttribute(attr));
      if (found) return found;
    }
    const scheme = parseTheme(window.parent.getComputedStyle?.(el).colorScheme);
    if (scheme) return scheme;
    return parseTheme(el.className);
  } catch { return null; } // 跨域 iframe 读不到父文档
}
function injectedTheme(): SystemTheme | null {
  if (!inHost()) return null;
  const w = window as any;
  for (const key of ['fnTheme', 'trimTheme', '__FN_THEME__', '__TRIM_THEME__', 'appTheme', 'themeMode', 'darkMode']) {
    const found = parseTheme(w[key]);
    if (found) return found;
  }
  return null;
}
function osTheme(): SystemTheme { return media?.matches ? 'dark' : 'light'; }

const queryOverride = queryTheme();
let hostTheme: SystemTheme | null = null;
function compute(): SystemTheme {
  return queryOverride || hostTheme || parentDomTheme() || injectedTheme() || cachedHostTheme() || osTheme();
}

export const systemTheme = ref<SystemTheme>(compute());
export function refreshSystemTheme() {
  const next = compute();
  if (next !== systemTheme.value) systemTheme.value = next;
}
function setHostTheme(theme: SystemTheme | null) {
  if (!theme) return;
  hostTheme = theme;
  try { localStorage.setItem(HOST_THEME_KEY, theme); } catch { /* 隐私模式忽略 */ }
  refreshSystemTheme();
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(undefined); }
    );
  });
}

// 旧 WebView 的 MediaQueryList 只有已废弃的 addListener
if (media) {
  const onChange = () => refreshSystemTheme();
  if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
  else if (typeof (media as any).addListener === 'function') (media as any).addListener(onChange);
}

/** SDK 的 u() 把 callHandler 返回值包成 { result: "<json string>" }，这里做同样解包 */
function unwrapBridgeMessage(raw: unknown): unknown {
  let msg: any = raw;
  if (typeof msg === 'string') {
    try { msg = JSON.parse(msg); } catch { return raw; }
  }
  if (msg && typeof msg === 'object' && 'result' in msg) {
    let result = msg.result;
    if (typeof result === 'string') {
      try { result = JSON.parse(result); } catch { /* 非 JSON，保留原值 */ }
    }
    return result;
  }
  return msg;
}

/**
 * 直连飞牛 WebView 桥。SDK 在 Android 上要等 flutterInAppWebViewPlatformReady，
 * 若页面脚本晚于该事件加载，SDK 的 initPromise 会永久挂起，getPlatformConfig()
 * 永远不返回；因此这里绕过 SDK 初始化，直接读 nightMode。
 */
async function readFnBridgeTheme(): Promise<SystemTheme | null> {
  const view = fnWebView();
  if (!view) return null;
  for (const handler of ['getPlatformConfig', 'getAppMessage']) {
    try {
      const raw = await withTimeout(Promise.resolve().then(() => view.callHandler(handler)), 2000);
      const theme = parseTheme(unwrapBridgeMessage(raw));
      if (theme) return theme;
    } catch { /* 宿主不支持该 handler */ }
  }
  return null;
}

let bridge: TrimApp | null = null;
function ensureHostBridge() {
  if (bridge || !inHost()) return;
  try {
    bridge = new TrimApp();
    // 新版桌面宿主会推送 os/theme；手机 App 不派发，由下面轮询兜底
    void withTimeout(bridge.$on('os/theme', (value: unknown) => {
      setHostTheme(parseTheme(value));
    }), 4000);
  } catch { /* 宿主无 SDK */ }
}
let refreshing = false;
async function refreshHostTheme() {
  if (!inHost() || refreshing) return;
  refreshing = true;
  try {
    ensureHostBridge();
    const direct = await readFnBridgeTheme();
    if (direct) { setHostTheme(direct); return; }
    const config = bridge ? await withTimeout(bridge.getPlatformConfig(), 2500) : undefined;
    // SDK 类型声明缺 os 字段，实际返回移动端主题在 config.os.theme（与官方 fnmusic 扩展一致）
    const cfg = config as any;
    const theme = parseTheme(cfg?.theme) || parseTheme(cfg?.os?.theme) || parseTheme(cfg);
    if (theme) setHostTheme(theme);
  } finally { refreshing = false; }
}

function requestHostTheme() {
  if (!isEmbedded) return;
  try {
    window.parent.postMessage({ type: 'lpn:theme-request', app: 'long-password-note' }, '*');
  } catch { /* 宿主可能拒绝消息 */ }
}
// 无条件注册：宿主消息或 JS 桥可能晚于脚本注入
window.addEventListener('message', (event: MessageEvent) => {
  if (!inHost()) return;
  // iframe 只收父窗口消息；顶层 WebView 收 native 注入（source 为 null / 自身）
  if (isEmbedded) {
    try { if (event.source !== window.parent) return; } catch { return; }
  } else if (event.source && event.source !== window) return;
  let payload: any = event.data;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return; }
  }
  if (!payload || typeof payload !== 'object') return;
  const kind = String(payload.type ?? payload.event ?? payload.action ?? '');
  const hasThemeKey = ['theme', 'nightMode', 'isDark', 'darkMode', 'colorScheme', 'mode', 'os'].some((k) => k in payload);
  if (!/theme|night/i.test(kind) && !hasThemeKey) return;
  setHostTheme(parseTheme(payload));
});
requestHostTheme();
window.addEventListener('load', requestHostTheme);
window.addEventListener('flutterInAppWebViewPlatformReady', () => void refreshHostTheme());
void refreshHostTheme();

const onVisible = () => { requestHostTheme(); refreshSystemTheme(); void refreshHostTheme(); };
window.addEventListener('focus', onVisible);
window.addEventListener('pageshow', onVisible);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') onVisible();
});
// 手机 App 的 SDK 不支持主题变更事件；低频轮询同时兼顾「JS 桥晚注入」与主题切换
setInterval(() => {
  if (document.visibilityState === 'visible') void refreshHostTheme();
}, 5000);
let earlyChecks = 0;
const earlyTimer = setInterval(() => {
  earlyChecks += 1;
  if (inHost()) { void refreshHostTheme(); clearInterval(earlyTimer); }
  else if (earlyChecks >= 15) clearInterval(earlyTimer);
}, 1000);
