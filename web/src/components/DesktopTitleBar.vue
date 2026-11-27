<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import BrandLogo from './BrandLogo.vue';
import AppearancePopover from './AppearancePopover.vue';
import { getDesktopWindow } from '../desktopWindow';
import { ui, session, setTheme, setLang } from '../state';
import { LOCALE_META } from '../locales';

defineProps<{ showLoginTools?: boolean }>();

const isTauri = typeof window !== 'undefined' && (('__TAURI_INTERNALS__' in window) || '__TAURI__' in window);
const isMax = ref(false);
const showAppearance = ref(false);
const themeIcon = computed(() => ui.theme === 'light' ? 'sun' : ui.theme === 'dark' ? 'moon' : 'system');
const langShort = computed(() => LOCALE_META[ui.lang]?.short || '简');
const appName = computed(() => session.meta?.siteName || '龙密记');

function cycleTheme() { setTheme(ui.theme === 'light' ? 'dark' : ui.theme === 'dark' ? 'system' : 'light'); }
// 主题设置菜单：Teleport 到 body 并 fixed 定位，脱离标题栏 Backdrop Root，修复背景透明
const appearanceBtn = ref<HTMLElement | null>(null);
const appearancePos = ref({ top: 0, right: 0 });
function toggleAppearance() {
  showAppearance.value = !showAppearance.value;
  if (showAppearance.value && appearanceBtn.value) {
    const r = appearanceBtn.value.getBoundingClientRect();
    appearancePos.value = { top: Math.round(r.bottom + 8), right: Math.round(window.innerWidth - r.right) };
  }
}
function cycleLang() {
  const order = Object.keys(LOCALE_META);
  setLang(order[(order.indexOf(ui.lang) + 1) % order.length]);
  showAppearance.value = false;
}
function onDocClick(e: MouseEvent) {
  if (!showAppearance.value) return;
  // 菜单已 Teleport 到 body，需同时把菜单自身（.appearance）排除在「点外部关闭」之外
  if (!(e.target as HTMLElement)?.closest('.dtb-pop-anchor, .appearance')) showAppearance.value = false;
}
async function syncMax() { try { isMax.value = await getDesktopWindow().isMaximized(); } catch { /* noop */ } }
async function minimize() { try { await getDesktopWindow().minimize(); } catch { /* noop */ } }
async function toggleMax() {
  try { await getDesktopWindow().toggleMaximize(); } catch { /* noop */ }
  await syncMax();
}
async function close() { try { await getDesktopWindow().close(); } catch { /* noop */ } }

onMounted(async () => {
  if (!isTauri) return;
  try { await syncMax(); } catch { /* noop */ }
  window.addEventListener('resize', syncMax);
  document.addEventListener('click', onDocClick, true);
});
onUnmounted(() => {
  window.removeEventListener('resize', syncMax);
  document.removeEventListener('click', onDocClick, true);
});
</script>

<template>
  <div v-if="isTauri" class="desktop-titlebar">
    <div class="dtb-brand" data-tauri-drag-region>
      <BrandLogo :size="18" :round="5" />
      <span class="dtb-name">{{ appName }}</span>
    </div>

    <div class="dtb-drag" data-tauri-drag-region @dblclick="toggleMax"></div>

    <div v-if="showLoginTools" class="dtb-tools">
      <button class="dtb-tool" type="button" title="主题切换" @click="cycleTheme"><Icon :name="themeIcon" :size="15" /></button>
      <div class="dtb-pop-anchor">
        <button ref="appearanceBtn" class="dtb-tool" type="button" :class="{ active: showAppearance }" title="主题设置" @click="toggleAppearance"><Icon name="palette" :size="15" /></button>
        <AppearancePopover v-if="showAppearance" :pos="appearancePos" />
      </div>
      <button class="dtb-tool dtb-lang" type="button" title="语言切换" @click="cycleLang"><Icon name="languages" :size="14" /><span>{{ langShort }}</span></button>
      <span class="dtb-sep" />
    </div>

    <div class="dtb-actions">
      <button class="dtb-win" type="button" title="最小化" @click="minimize"><Icon name="minimize" :size="15" /></button>
      <button class="dtb-win" type="button" :title="isMax ? '还原' : '最大化'" @click="toggleMax"><Icon :name="isMax ? 'restore' : 'maximize'" :size="14" /></button>
      <button class="dtb-win dtb-close" type="button" title="关闭" @click="close"><Icon name="x" :size="15" /></button>
    </div>
  </div>
</template>

<style scoped>
.desktop-titlebar{
  flex:none; height:40px; display:flex; align-items:center;
  background-color:var(--glass-chrome-bg); background-image:var(--glass-scrim);
  -webkit-backdrop-filter:var(--glass-chrome-filter); backdrop-filter:var(--glass-chrome-filter);
  border-bottom:1px solid var(--glass-hairline);
  box-shadow:var(--glass-highlight);
  -webkit-app-region:drag; user-select:none; padding-left:12px; position:relative; z-index:60;
}
.dtb-brand{ display:flex; align-items:center; gap:9px; flex:none; padding-right:14px; -webkit-app-region:drag; }
.dtb-name{ font-size:12.5px; font-weight:750; letter-spacing:.2px; color:var(--text); white-space:nowrap; }
.dtb-drag{ flex:1; min-width:0; height:100%; -webkit-app-region:drag; }
.dtb-tools{ display:flex; align-items:center; gap:2px; flex:none; padding-right:6px; -webkit-app-region:no-drag; }
.dtb-tool{
  height:30px; min-width:30px; padding:0 7px; display:inline-flex; align-items:center; justify-content:center; gap:5px;
  border:0; border-radius:7px; background:transparent; color:var(--text-2); cursor:pointer; -webkit-app-region:no-drag;
}
.dtb-tool:hover, .dtb-tool.active{ background:var(--surface-3); color:var(--text); }
.dtb-lang span{ font-size:11.5px; font-weight:700; }
.dtb-pop-anchor{ position:relative; -webkit-app-region:no-drag; }
.dtb-sep{ width:1px; height:18px; margin:0 6px 0 8px; background:var(--border); }
.dtb-actions{ display:flex; align-items:center; flex:none; -webkit-app-region:no-drag; }
.dtb-win{
  width:46px; height:40px; border:0; background:transparent; color:var(--text-2);
  display:grid; place-items:center; cursor:pointer; -webkit-app-region:no-drag;
}
.dtb-win:hover{ background:var(--surface-3); color:var(--text); }
.dtb-win.dtb-close:hover{ background:#e81123; color:#fff; }
/* 拖拽区内的按钮需可点击 */
.desktop-titlebar button{ -webkit-app-region:no-drag; }
</style>
