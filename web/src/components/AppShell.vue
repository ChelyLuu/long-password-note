<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import SideNav from './SideNav.vue';
import TopBar from './TopBar.vue';
import GlobalSearch from './GlobalSearch.vue';
import { ui, route, go, PAGE_KEYS } from '../state';
import { t } from '../locales';

const bottomItems = computed(() => route.value.space === 'admin'
  ? ['overview', 'users', 'audit', 'backup', 'system']
  : ['home', 'vault', 'shares', 'ledger', 'notes']);
/** 底部导航角标：键为页面 key，值为展示文本（如 { shares: '3' }）；无数据即不渲染 */
const badges: Record<string, string> = {};
const icons: Record<string, string> = {
  home: 'home', vault: 'key', ledger: 'wallet', notes: 'note', shares: 'share', friends: 'users',
  notifications: 'bell', settings: 'settings',
  overview: 'dashboard', users: 'users', audit: 'audit', backup: 'backup', system: 'server'
};
function onKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ui.searchOpen = !ui.searchOpen; }
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="app-shell" :class="{ 'is-collapsed': ui.sidebarCollapsed, 'nav-open': ui.mobileNav }">
    <div class="nav-scrim" @click="ui.mobileNav = false" />
    <SideNav />
    <div class="main">
      <TopBar />
      <main class="content"><slot /></main>
    </div>
    <nav class="bottom-nav">
      <button v-for="p in bottomItems" :key="p" class="bn-item" :class="{ active: route.page === p }" @click="go(route.space, p)">
        <Icon :name="icons[p]" />
        <i v-if="badges[p]" class="bn-badge">{{ badges[p] }}</i>
        <span>{{ t(PAGE_KEYS[p] || ('nav.' + p)) }}</span>
      </button>
    </nav>
    <slot name="fab" />
    <GlobalSearch />
  </div>
</template>
