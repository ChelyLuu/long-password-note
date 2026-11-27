import { getCurrentWindow } from '@tauri-apps/api/window';
import { LogicalSize } from '@tauri-apps/api/dpi';

const KEY = 'lpn.desktop.windowState';
const MIN_W = 480;
const MIN_H = 360;

type WinState = { w: number; h: number; max: boolean };
type Win = ReturnType<typeof getCurrentWindow>;

let win: Win | null = null;
let state: WinState = { w: 0, h: 0, max: false };
let timer: ReturnType<typeof setTimeout> | null = null;

export function getDesktopWindow(): Win {
  if (!win) win = getCurrentWindow();
  return win;
}

function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!state.w || !state.h) return;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* noop */ }
}
function persist() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, 200);
}
function read(): WinState | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!s || typeof s.w !== 'number' || typeof s.h !== 'number') return null;
    if (!Number.isFinite(s.w) || !Number.isFinite(s.h)) return null;
    if (s.w < MIN_W || s.h < MIN_H || s.w > 10000 || s.h > 10000) return null;
    return { w: Math.round(s.w), h: Math.round(s.h), max: !!s.max };
  } catch { return null; }
}

/**
 * 恢复并持久化窗口大小。
 * 关键：最大化状态只记录 max=true，不把全屏尺寸写回正常尺寸；
 * 下次启动只调用 maximize()，避免「最大化后重启变成全屏非最大化窗口」。
 */
export async function initWindowState() {
  const w = getDesktopWindow();
  const saved = read();
  if (saved) {
    state = { ...saved };
    try {
      if (saved.max) await w.maximize();
      else await w.setSize(new LogicalSize(saved.w, saved.h));
    } catch { /* 权限或平台异常时沿用配置默认尺寸 */ }
  } else {
    state.w = window.innerWidth;
    state.h = window.innerHeight;
    try { state.max = await w.isMaximized(); } catch { state.max = false; }
    flush();
  }

  // 用浏览器 resize 事件，无需额外 Tauri 事件权限；最大化时不覆盖正常尺寸
  window.addEventListener('resize', () => {
    const ww = window.innerWidth, wh = window.innerHeight;
    if (ww < MIN_W || wh < MIN_H) return;
    void (async () => {
      let max = false;
      try { max = await win!.isMaximized(); } catch { /* noop */ }
      state.max = max;
      if (!max) { state.w = ww; state.h = wh; }
      persist();
    })();
  });
  // 关闭前确保最后一次调整已落盘
  window.addEventListener('beforeunload', flush);
}

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && (('__TAURI_INTERNALS__' in window) || '__TAURI__' in window);
}

/**
 * 桌面端启动入口：主窗口以 visible:false 创建，先在后台恢复上次尺寸并居中，再显示，
 * 避免用户看到「配置默认尺寸 → 上次调整尺寸」的跳变。
 * 无论恢复是否成功都在 finally 中显示窗口；Rust 侧另有兜底 show 防止前端异常时不显示。
 */
export async function restoreWindowAndShow() {
  const w = getDesktopWindow();
  try {
    await initWindowState();
    let max = false;
    try { max = await w.isMaximized(); } catch { /* noop */ }
    if (!max) {
      try { await w.center(); } catch { /* noop */ }
    }
  } catch { /* 恢复失败时沿用配置默认尺寸 */ }
  finally {
    try { await w.show(); } catch { /* noop */ }
  }
}
