// 在系统默认浏览器中打开外部链接。
// - Web（飞牛 Web 应用）：交由浏览器原生 target=_blank 在新标签打开即可。
// - 桌面（Tauri）：走官方 shell 插件 open，避免链接在应用内 webview 打开。
export const isTauri =
  typeof window !== 'undefined' &&
  (('__TAURI_INTERNALS__' in window) || '__TAURI__' in window);

type ShellOpen = (url: string) => Promise<void>;
let shellOpen: ShellOpen | null | undefined;

async function getShellOpen(): Promise<ShellOpen | null> {
  if (shellOpen !== undefined) return shellOpen;
  try {
    const mod = await import('@tauri-apps/plugin-shell');
    shellOpen = (mod as unknown as { open: ShellOpen }).open;
  } catch {
    shellOpen = null;
  }
  return shellOpen;
}

export async function openExternal(url: string): Promise<void> {
  // 仅允许 http(s)，屏蔽 javascript:/data: 等潜在危险协议。
  if (!/^https?:\/\//i.test(url)) return;
  if (isTauri) {
    const fn = await getShellOpen();
    if (fn) {
      try {
        await fn(url);
        return;
      } catch {
        /* 落到下方兜底 */
      }
    }
  }
  // 兜底：桌面端 shell 插件缺失时退化为新窗口；Web 端此分支通常不被调用（原生已打开）。
  window.open(url, '_blank', 'noopener,noreferrer');
}
