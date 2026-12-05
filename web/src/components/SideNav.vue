<script setup lang="ts">
import { computed } from 'vue';
import Icon from './Icon.vue';
import Avatar from './Avatar.vue';
import BrandLogo from './BrandLogo.vue';
import { ui, route, go, session, isAdmin, notifications, totalUnread } from '../state';
import { t } from '../locales';

// 好友管理已并入共享中心的「好友」Tab，侧栏不再单列入口。
// 前 5 项归「我的空间」，其余归「管理」，分界随项目数调整。
const userNav = [
  { page: 'home', icon: 'home' }, { page: 'vault', icon: 'key' }, { page: 'ledger', icon: 'wallet' },
  { page: 'notes', icon: 'note' }, { page: 'shares', icon: 'share' },
  { page: 'notifications', icon: 'bell' },
  { page: 'profile', icon: 'user' }, { page: 'settings', icon: 'settings' }
];
const adminNav = [
  { page: 'overview', icon: 'dashboard' }, { page: 'users', icon: 'users' }, { page: 'audit', icon: 'audit' },
  { page: 'backup', icon: 'backup' }, { page: 'system', icon: 'server' }
];
const collapseIcon = computed(() => (ui.sidebarCollapsed && window.innerWidth > 900 ? 'chevronsRight' : 'chevronsLeft'));
// 窄屏（≤900px）侧栏是抽屉：底部的收合按钮应关闭抽屉，而不是切换桌面端的收合状态
function toggleSidebar() {
  if (window.innerWidth <= 900) { ui.mobileNav = false; return; }
  ui.sidebarCollapsed = !ui.sidebarCollapsed;
}
const groups = computed(() => {
  if (route.value.space === 'admin') return [{ title: t('nav.manage'), items: adminNav }];
  return [
    { title: t('nav.main'), items: userNav.slice(0, 5) },
    { title: t('nav.manage'), items: userNav.slice(5) }
  ];
});
function nav(page: string) { go(route.value.space, page); }
</script>

<template>
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-mark"><BrandLogo :size="36" :round="11" /></div>
      <div class="brand-text">
        <div class="brand-name">{{ session.meta?.siteName || '龙密记' }}</div>
        <div class="brand-sub">LONG PASSWORD NOTE</div>
      </div>
    </div>

    <div class="space-switcher" v-if="isAdmin()">
      <button class="workspace-btn" :class="{ active: route.space === 'user' }" :title="t('app.workspace')" @click="go('user', 'home')">
        <Icon name="home" /><span>{{ t('app.workspace') }}</span>
      </button>
      <button class="workspace-btn" :class="{ active: route.space === 'admin' }" :title="t('app.console')" @click="go('admin', 'overview')">
        <Icon name="server" /><span>{{ t('app.console') }}</span><Icon name="arrowRight" class="sw-arrow" />
      </button>
    </div>

    <div class="side-scroll">
      <template v-for="group in groups" :key="group.title">
        <div class="nav-title">{{ group.title }}</div>
        <button v-for="item in group.items" :key="item.page" class="nav-item"
          :class="{ active: route.page === item.page }" :title="t('nav.' + item.page)" @click="nav(item.page)">
          <Icon :name="item.icon" class="nav-icon" />
          <span class="nav-label">{{ t('nav.' + item.page) }}</span>
          <span v-if="item.page === 'notifications' && totalUnread" class="nav-badge nav-count">{{ totalUnread > 99 ? '99+' : totalUnread }}</span>
        </button>
      </template>
      <div v-if="isAdmin()" class="side-admin-card" style="margin-top:18px;padding:12px;border-radius:12px;background:var(--surface-2);border:1px solid var(--border)">
        <div class="row" style="gap:8px;font-size:11.5px;color:var(--text-2)">
          <Icon name="shieldCheck" :size="15" /> {{ route.space === 'admin' ? t('nav.toWorkspace') : t('nav.toConsole') }}
        </div>
        <button class="btn sm soft block mt-8" @click="go(route.space === 'admin' ? 'user' : 'admin', route.space === 'admin' ? 'home' : 'overview')">
          {{ route.space === 'admin' ? t('nav.toWorkspace') : t('nav.toConsole') }}
        </button>
      </div>
    </div>

    <div class="side-foot">
      <div class="side-user" @click="go('user', 'profile')">
        <Avatar :name="session.user?.displayName || '?'" :color="session.user?.avatarColor" :src="session.user?.avatar" />
        <div class="side-foot-text">
          <div class="side-user-name">{{ session.user?.displayName }}</div>
          <div class="side-user-role">{{ session.user?.role === 'admin' ? t('c.admin') : t('c.member') }}</div>
        </div>
        <button class="side-collapse" :title="t('nav.collapse')" @click.stop="toggleSidebar">
          <Icon :name="collapseIcon" :size="16" />
        </button>
      </div>
    </div>
  </aside>
</template>
