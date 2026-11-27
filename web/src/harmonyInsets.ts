/**
 * 鸿蒙宿主安全区同步。
 *
 * ArkWeb 的 env(safe-area-inset-*) 在真机上拿不到值（窗口已全屏，值恒为 0），
 * 因此由原生按避让区（状态栏 / 手势条 / 横屏左右）算出 vp 高度，经 JSBridge
 * 同步方法下发，这里写进 CSS 变量，样式统一引用 var(--sat) 等：
 *   --sat 顶部（状态栏）  --sab 底部（手势条）
 *   --sal 左侧           --sar 右侧
 * 浏览器 / 桌面端没有该桥，变量保持 0，布局与之前一致。
 *
 * 注意：桥对象与生物识别共用 window.LpnHarmonyBio（ArkWeb 一个 Web 只能挂一个 proxy 对象），
 * 这里不重复声明全局类型，用局部类型断言取值。
 */
type InsetsBridge = { insets?: () => string };

function hostBridge(): InsetsBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { LpnHarmonyBio?: InsetsBridge }).LpnHarmonyBio;
}

/** 当前页面是否由鸿蒙宿主注入了安全区能力 */
export function hasHarmonyInsets(): boolean {
  const bridge = hostBridge();
  return !!bridge && typeof bridge.insets === 'function';
}

let lastRaw = '';

function toPx(v: string | undefined): number {
  const n = parseFloat(v || '0');
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 读取一次并写入 CSS 变量；数值未变化时跳过，避免无谓的样式抖动 */
export function applyHarmonyInsets(): void {
  const bridge = hostBridge();
  if (!bridge || typeof bridge.insets !== 'function') return;
  let raw = '';
  try { raw = String(bridge.insets() || ''); } catch { return; }
  if (!raw || raw === '0,0,0,0' || raw === lastRaw) return;
  lastRaw = raw;
  const [top, bottom, left, right] = raw.split(',');
  const style = document.documentElement.style;
  style.setProperty('--sat', `${toPx(top)}px`);
  style.setProperty('--sab', `${toPx(bottom)}px`);
  style.setProperty('--sal', `${toPx(left)}px`);
  style.setProperty('--sar', `${toPx(right)}px`);
}

/**
 * 把用户选择的主题模式（不是解析后的深浅色）同步给宿主：
 * - dark/light：原生落成应用级 colorMode，启动窗口与加载页不会闪另一种颜色；
 * - system：写回 NOT_SET，让 WebView 的 prefers-color-scheme 真实跟随系统。
 * 若这里传解析后的颜色，选了「跟随系统」也会把原生锁死在当时的颜色，系统切换就失效。
 */
type ThemeBridge = { setTheme?: (theme: string) => string };

let lastHostTheme = '';

export function syncHostTheme(choice: 'light' | 'dark' | 'system'): void {
  if (typeof window === 'undefined' || choice === lastHostTheme) return;
  const bridge = (window as unknown as { LpnHarmonyBio?: ThemeBridge }).LpnHarmonyBio;
  if (!bridge || typeof bridge.setTheme !== 'function') return;
  lastHostTheme = choice;
  try { bridge.setTheme(choice); } catch { /* 宿主不支持时忽略 */ }
}

/**
 * 启动同步：桥在页面加载后才注入，先密集重试几秒，之后低频兜底；
 * 旋转、折叠、软键盘弹起都会改变避让区，用 resize/orientationchange 立即刷新。
 */
export function startHarmonyInsetsSync(): void {
  applyHarmonyInsets();
  let tries = 0;
  const timer = window.setInterval(() => {
    applyHarmonyInsets();
    if (++tries > 20) window.clearInterval(timer);
  }, 150);
  window.setInterval(applyHarmonyInsets, 1200);
  window.addEventListener('resize', applyHarmonyInsets);
  window.addEventListener('orientationchange', applyHarmonyInsets);
}
