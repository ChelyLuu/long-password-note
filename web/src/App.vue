<script setup lang="ts">
import { computed, watch, onMounted, onUnmounted } from 'vue';
import AppShell from './components/AppShell.vue';
import ToastHost from './components/ToastHost.vue';
import ConfirmHost from './components/ConfirmHost.vue';
import LoginView from './views/LoginView.vue';

import HomeView from './views/user/HomeView.vue';
import VaultView from './views/user/VaultView.vue';
import LedgerView from './views/user/LedgerView.vue';
import NotesView from './views/user/NotesView.vue';
import SharesView from './views/user/SharesView.vue';
import NotificationsView from './views/user/NotificationsView.vue';
import ProfileView from './views/user/ProfileView.vue';
import SettingsView from './views/user/SettingsView.vue';

import OverviewView from './views/admin/OverviewView.vue';
import UsersView from './views/admin/UsersView.vue';
import AuditView from './views/admin/AuditView.vue';
import BackupView from './views/admin/BackupView.vue';
import SystemView from './views/admin/SystemView.vue';

import { session, route, bootstrap, isAdmin, go, toast, applyAppearance } from './state';
import { setToken } from './api';
import { t } from './locales';
import DesktopTitleBar from './components/DesktopTitleBar.vue';
const isTauri = typeof window !== 'undefined' && (('__TAURI_INTERNALS__' in window) || '__TAURI__' in window);

const views: Record<string, any> = {
  'user/home': HomeView, 'user/vault': VaultView, 'user/ledger': LedgerView,
  'user/notes': NotesView, 'user/shares': SharesView, 'user/friends': SharesView,
  'user/notifications': NotificationsView,
  'user/profile': ProfileView, 'user/settings': SettingsView,
  'admin/overview': OverviewView, 'admin/users': UsersView, 'admin/audit': AuditView,
  'admin/backup': BackupView, 'admin/system': SystemView
};
const current = computed(() => views[`${route.value.space}/${route.value.page}`] || HomeView);
const viewKey = computed(() => `${route.value.space}/${route.value.page}`);

watch(() => route.value, (r) => {
  if (session.user && r.space === 'admin' && !isAdmin()) go('user', 'home');
}, { immediate: true });

function onUnauthorized() {
  if (!session.user) return;
  setToken('');
  session.user = null;
  session.locked = true;
  toast(t('toast.relogin'), 'info');
}
onMounted(() => {
  applyAppearance();
  bootstrap();
  window.addEventListener('aegis:unauthorized', onUnauthorized);
});
onUnmounted(() => window.removeEventListener('aegis:unauthorized', onUnauthorized));
</script>

<template>
  <div class="desk-root">
    <DesktopTitleBar v-if="isTauri" :show-login-tools="!session.ready || !session.user" />
    <LoginView v-if="!session.ready || !session.user" />
    <AppShell v-else>
      <component :is="current" :key="viewKey" />
    </AppShell>
  </div>
  <ToastHost />
  <ConfirmHost />
</template>

<style scoped>
.desk-root{ height:100dvh; display:flex; flex-direction:column; overflow:hidden; }
/* 自定义标题栏占位：登录页与主界面均让出顶部高度，填满剩余空间 */
.desk-root > .app-shell, .desk-root > .login-page{ min-height:0; flex:1 1 auto; }
/* 登录页高度由父容器确定，内部表单区自行滚动，不把滚动条顶到窗口外 */
.desk-root > .login-page{ height:100%; }
</style>
