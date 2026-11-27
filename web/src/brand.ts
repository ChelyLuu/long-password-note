export const LOGO_VARIANTS = ['a', 'b', 'c', 'd', 'e'] as const;
export type LogoVariant = typeof LOGO_VARIANTS[number];

/** 最终选定的默认方案；用户在 /brand/logos.html 的选择会临时覆盖它 */
export const BRAND_VARIANT: LogoVariant = 'a';
export const LOGO_STORAGE_KEY = 'lpn.logo';
export const LOGO_EVENT = 'lpn:logo';

export const BRAND_LOGOS: { id: LogoVariant; name: string; en: string }[] = [
  { id: 'a', name: '龙鳞盾', en: 'Dragon Scale Shield' },
  { id: 'b', name: '朱印龙字', en: 'Seal of the Dragon' },
  { id: 'c', name: '密卷', en: 'The Sealed Scroll' },
  { id: 'd', name: '双 L 互锁', en: 'Interlocked L' },
  { id: 'e', name: '双龙环', en: 'Twin Dragon Loop' }
];

/** 龙鳞盾的渐变配色方案，仅作用于方案 A */
export const GRADIENTS = [
  { id: 'twilight', name: '靛紫霞光', en: 'Twilight', desc: '深靛 → 紫罗兰 → 玫粉，保留品牌紫调但过渡鲜明', colors: ['#4338CA', '#8B5CF6', '#DB2777'] },
  { id: 'aurora', name: '极光蓝青', en: 'Aurora', desc: '宝蓝 → 深青 → 天青，冷冽清爽、科技感强', colors: ['#2563EB', '#0891B2', '#22B8CF'] },
  { id: 'sunset', name: '暮光橙金', en: 'Sunset', desc: '暖橙 → 玫红 → 紫，温暖有活力', colors: ['#EA580C', '#E11D48', '#9333EA'] },
  { id: 'emerald', name: '翡翠青绿', en: 'Emerald', desc: '墨绿 → 翠绿 → 黄绿，沉稳自然', colors: ['#0F766E', '#059669', '#65A30D'] },
  { id: 'cosmos', name: '深空靛蓝', en: 'Cosmos', desc: '深夜蓝 → 靛蓝 → 亮蓝，深邃克制', colors: ['#1E1B4B', '#4338CA', '#0284C7'] },
  { id: 'royal', name: '霞光紫金', en: 'Royal', desc: '紫罗兰 → 玫红 → 琥珀金，华丽醒目', colors: ['#6D28D9', '#BE185D', '#F59E0B'] }
] as const;
export type GradientId = typeof GRADIENTS[number]['id'];
export const DEFAULT_GRADIENT: GradientId = 'twilight';
export const GRADIENT_STORAGE_KEY = 'lpn.grad';
export const GRADIENT_EVENT = 'lpn:grad';

export function activeLogoVariant(): LogoVariant {
  try {
    const saved = localStorage.getItem(LOGO_STORAGE_KEY);
    if (saved && (LOGO_VARIANTS as readonly string[]).includes(saved)) return saved as LogoVariant;
  } catch { /* 隐私模式下忽略 */ }
  return BRAND_VARIANT;
}

export function activeGradient() {
  try {
    const id = localStorage.getItem(GRADIENT_STORAGE_KEY);
    const hit = GRADIENTS.find((g) => g.id === id);
    if (hit) return hit;
  } catch { /* 隐私模式下忽略 */ }
  return GRADIENTS[0];
}

/**
 * 静态资源基准。
 * 飞牛 micro_app 网关把应用挂在 /app/<应用名>/ 子路径下，后端会在 index.html 注入
 * window.__LPN_BASE__（见 server/src/index.js）；独立端口 / Tauri 下没有注入。
 * 这里不能用根绝对路径 /brand/...：在网关下它会被解析到飞牛主站而非应用，
 * 返回 404（日志里的 twilight.svg 404），Logo 就会退化成 alt 文字。
 */
function assetBase(): string {
  const injected = typeof window !== 'undefined' ? (window as any).__LPN_BASE__ : '';
  if (typeof injected === 'string' && injected) return injected.replace(/\/+$/, '');
  // 与 Vite 的 base: './' 保持一致：相对文档路径，适配根路径与任意子路径挂载
  return '.';
}

/** 当前应显示的 Logo 资源：方案 A 使用所选渐变，其它方案使用静态 SVG */
export function logoSrc(): string {
  const v = activeLogoVariant();
  const file = v === 'a' ? `gradient/${activeGradient().id}.svg` : `logo-${v}.svg`;
  return `${assetBase()}/brand/${file}`;
}
