// 服务器地址历史记录：只记录「成功登录过」的地址，最新在前，供欢迎页快速切换。
// 存储键独立于 aegis.server（当前生效地址），删除历史不影响已保存的连接地址。
const KEY = 'lpn.server.history';
const MAX = 8;

/** 统一格式：去空格、去末尾斜杠（与 api.ts 的 setServerUrl 保持一致） */
export function normalizeServer(value: unknown): string {
  return String(value ?? '').trim().replace(/\/+$/, '');
}

export function getServerHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const list: string[] = [];
    for (const item of raw) {
      const v = normalizeServer(item);
      if (!v) continue;
      if (list.some((x) => x.toLowerCase() === v.toLowerCase())) continue;
      list.push(v);
      if (list.length >= MAX) break;
    }
    return list;
  } catch { return []; }
}

function save(list: string[]): string[] {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* 隐私模式可能不可用 */ }
  return list;
}

/** 连接成功后写入历史（已在列表中的地址会被提到最前） */
export function rememberServer(value: string): string[] {
  const v = normalizeServer(value);
  if (!v) return getServerHistory();
  const rest = getServerHistory().filter((x) => x.toLowerCase() !== v.toLowerCase());
  return save([v, ...rest].slice(0, MAX));
}

/** 从历史中移除某个地址 */
export function forgetServer(value: string): string[] {
  const v = normalizeServer(value).toLowerCase();
  return save(getServerHistory().filter((x) => x.toLowerCase() !== v));
}
