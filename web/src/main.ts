import { createApp } from 'vue';
import App from './App.vue';
import { logoSrc, LOGO_EVENT, GRADIENT_EVENT } from './brand';
import { isDesktop, restoreWindowAndShow } from './desktopWindow';
import { startHarmonyInsetsSync } from './harmonyInsets';
import { initTooltip } from './tooltip';
import './styles/tokens.css';
import './styles/app.css';

startHarmonyInsetsSync();

function syncFavicon() {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
  link.type = 'image/svg+xml';
  link.href = logoSrc();
}
syncFavicon();
window.addEventListener(LOGO_EVENT, syncFavicon);
window.addEventListener(GRADIENT_EVENT, syncFavicon);
window.addEventListener('storage', syncFavicon);

createApp(App).mount('#app');
initTooltip();

// 桌面端主窗口以隐藏状态创建：恢复上次尺寸并居中后再显示，消除启动时的尺寸跳变
if (isDesktop()) void restoreWindowAndShow();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || sessionStorage.getItem('lpn.sw.reloaded')) return;
    sessionStorage.setItem('lpn.sw.reloaded', '1');
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((registration) => { registration.update().catch(() => undefined); })
      .catch(() => { /* 离线能力可选 */ });
  });
}
