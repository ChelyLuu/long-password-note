/** 把各种宿主返回的「主题值」归一化为 light / dark；无依赖，便于单独测试。 */
export type SystemTheme = 'light' | 'dark';

const DARK = /dark|night|black/i;
const LIGHT = /light|day|white/i;

export function parseTheme(value: unknown, depth = 0): SystemTheme | null {
  // 飞牛移动 App 的 getAppMessage() 用 nightMode（布尔 / 1|0 / 'true'）表示夜间模式
  if (value === true || value === 1 || value === '1' || value === 'true') return 'dark';
  if (value === false || value === 0 || value === '0' || value === 'false') return 'light';
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (!s) return null;
    if (DARK.test(s)) return 'dark';
    if (LIGHT.test(s)) return 'light';
    return null;
  }
  if (value && typeof value === 'object' && depth < 4) {
    const obj = value as Record<string, unknown>;
    for (const key of [
      'nightMode', 'isDark', 'darkMode', 'theme', 'colorScheme', 'mode',
      'data', 'result', 'payload', 'detail', 'config', 'args', 'value', 'os'
    ]) {
      if (!(key in obj)) continue;
      const found = parseTheme(obj[key], depth + 1);
      if (found) return found;
    }
  }
  return null;
}
