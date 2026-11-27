/**
 * 全局 Tooltip：统一接管浏览器原生 title 提示。
 *
 * 做法是把 DOM 上的 title 迁移到 data-lpn-tip，再用一个 fixed 浮层按当前主题渲染。
 * 采用「属性迁移 + 事件委托」，项目里上百处 title（含动态 :title、语言切换后的重渲染）
 * 无需逐个改写；MutationObserver 会自动接管后续新增的节点与属性变化。
 */

import { isDesktop } from './desktopWindow';

const ATTR = 'data-lpn-tip';
const SKIP = 'data-lpn-tip-off';
// 普通浏览器按响应式断点判断；Tauri 桌面窗口无论缩到多窄都保留 Tooltip
const DESKTOP_MIN_WIDTH = 901;

function desktopTooltips(): boolean {
  if (typeof window === 'undefined') return false;
  // 鸿蒙 WebView / 触屏设备不显示浮层，避免点按时的提示框干扰
  const w = window as any;
  if (/HarmonyOS|OpenHarmony/i.test(navigator.userAgent) || w.LpnHarmonyBio) return false;
  if (isDesktop()) return true;
  if (window.innerWidth < DESKTOP_MIN_WIDTH) return false;
  return typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches;
}

let host: HTMLDivElement | null = null;
let current: Element | null = null;
let hideTimer = 0;

function ensureHost(): HTMLDivElement {
  if (host && host.isConnected) return host;
  host = document.createElement('div');
  host.className = 'lpn-tooltip';
  host.setAttribute('role', 'tooltip');
  host.setAttribute('aria-hidden', 'true');
  document.body.appendChild(host);
  return host;
}

/** 迁移 title，避免浏览器再绘制自己的原生提示框。 */
function migrate(root: Node): void {
  if (host && host.contains(root)) return;
  if (!(root instanceof Element || root instanceof DocumentFragment || root instanceof Document)) return;
  const list: Element[] = [];
  if (root instanceof Element && root.hasAttribute('title')) list.push(root);
  (root as ParentNode).querySelectorAll<Element>('[title]').forEach((node) => list.push(node));
  for (const el of list) {
    if (el.hasAttribute(SKIP)) continue;
    const text = (el.getAttribute('title') || '').trim();
    el.removeAttribute('title');
    if (text) {
      el.setAttribute(ATTR, text);
      // 纯图标按钮无可见文本，补上无障碍名称；有文字的元素不覆盖其原有名称。
      if (!el.hasAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', text);
    } else {
      el.removeAttribute(ATTR);
    }
  }
}

function doHide(): void {
  window.clearTimeout(hideTimer);
  current = null;
  host?.classList.remove('is-visible');
}

function hide(immediate = false): void {
  window.clearTimeout(hideTimer);
  if (immediate) doHide();
  else hideTimer = window.setTimeout(doHide, 90);
}

function place(el: Element, tip: HTMLDivElement): void {
  const rect = el.getBoundingClientRect();
  if (!rect.width && !rect.height) { doHide(); return; }
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  if (!width || !height) return;
  const gap = 10;
  let top = rect.top - height - gap;
  let placement: 'top' | 'bottom' = 'top';
  if (top < 8) {
    placement = 'bottom';
    top = rect.bottom + gap;
  }
  top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
  const arrowX = Math.max(14, Math.min(rect.left + rect.width / 2 - left, width - 14));
  tip.dataset.placement = placement;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.style.setProperty('--tip-arrow-x', `${Math.round(arrowX)}px`);
}

function show(el: Element): void {
  // 非桌面环境（含移动端 / 鸿蒙）不显示浮层；桌面端窄窗口仍保留
  if (!desktopTooltips()) { doHide(); return; }
  const text = el.getAttribute(ATTR)?.trim();
  if (!text || el.hasAttribute('disabled')) { doHide(); return; }
  const tip = ensureHost();
  window.clearTimeout(hideTimer);
  current = el;
  tip.textContent = text;
  tip.classList.add('is-visible');
  place(el, tip);
}

function tipTarget(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest(`[${ATTR}]`) : null;
}

function onPointerOver(e: PointerEvent): void {
  if (e.pointerType === 'touch') return;
  const el = tipTarget(e.target);
  if (el && el !== current) show(el);
}

function onPointerOut(e: PointerEvent): void {
  if (!current) return;
  const next = e.relatedTarget;
  if (next instanceof Node && current.contains(next)) return;
  hide();
}

function onFocusIn(e: FocusEvent): void {
  const el = tipTarget(e.target);
  if (el && el.matches('button, a[href], [role="button"], .icon-btn')) show(el);
}

export function initTooltip(): void {
  // 桌面端（Tauri）打标记，让窄窗口也能显示自绘 Tooltip。
  if (isDesktop()) document.documentElement.classList.add('lpn-desktop');
  // 无论哪种视口都迁移 title：移动端借此去掉原生长按提示，但浮层只在桌面端创建/显示。
  // 事件监听保持常驻，窗口从窄屏放大到桌面后也能立即恢复 tooltip，无需刷新。
  migrate(document);

  document.addEventListener('pointerover', onPointerOver, true);
  document.addEventListener('pointerout', onPointerOut, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', () => hide(), true);
  window.addEventListener('scroll', () => hide(true), true);
  // 桌面窗口缩窄时保留 Tooltip（必要时重新定位），只有切到移动端才隐藏
  window.addEventListener('resize', () => {
    if (!desktopTooltips()) { hide(true); return; }
    if (current && host && host.classList.contains('is-visible')) place(current, host);
  });
  window.addEventListener('blur', () => doHide());

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') migrate(record.target);
      else if (record.type === 'childList') record.addedNodes.forEach(migrate);
    }
    if (current && !current.isConnected) doHide();
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['title']
  });
}
