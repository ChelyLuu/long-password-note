<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import Avatar from './Avatar.vue';
import { ui, route, go, session, setTheme, signOut, isAdmin, PAGE_KEYS, refreshNotifications, totalUnread, displayNotifications, markReminderRead, requestQuickCreate } from '../state';
import { t } from '../locales';
import { relativeTime } from '../utils/format';
import { notificationText, notificationIcon, notificationTone } from '../utils/notification';

const showQuick = ref(false);
const showUser = ref(false);
const showNotifications = ref(false);
// 快速新建菜单 / 通知菜单 / 用户菜单：全部 Teleport 到 body，
// 脱离 .topbar 的 backdrop-filter（顶栏自身是 G1 玻璃），
// 否则子元素的 backdrop-filter 只能模糊到父元素内部，无法穿透到顶栏下方的页面内容。
const quickBtn = ref<HTMLElement | null>(null);
const quickPos = ref({ top: 0, right: 0 });
const userBtn = ref<HTMLElement | null>(null);
const userPos = ref({ top: 0, right: 0 });
function toggleQuick() {
  showUser.value = false;
  showNotifications.value = false;
  showQuick.value = !showQuick.value;
  if (showQuick.value && quickBtn.value) {
    const r = quickBtn.value.getBoundingClientRect();
    quickPos.value = { top: Math.round(r.bottom + 10), right: Math.round(window.innerWidth - r.right) };
  }
}
const themeIcon = computed(() => ui.theme === 'light' ? 'sun' : ui.theme === 'dark' ? 'moon' : 'system');
const title = computed(() => t(PAGE_KEYS[route.value.page] || 'nav.home'));
const spaceName = computed(() => t(route.value.space === 'admin' ? 'app.console' : 'app.workspace'));

function cycleTheme() {
  setTheme(ui.theme === 'light' ? 'dark' : ui.theme === 'dark' ? 'system' : 'light');
}
function quickCreate(type: 'vault' | 'ledger' | 'notes') {
  showQuick.value = false;
  // 只登记意图并跳转，由目标页面在数据就绪后消费（不再靠固定延时派发事件）
  requestQuickCreate(type);
}
function toggleNotifications() {
  showQuick.value = false;
  showUser.value = false;
  showNotifications.value = !showNotifications.value;
  if (showNotifications.value) {
    refreshNotifications();
    // 与快速新建一致：Teleport 到 body，按按钮位置 fixed 定位，脱离顶栏 Backdrop Root
    if (notifBtn.value) {
      const r = notifBtn.value.getBoundingClientRect();
      notifPos.value = { top: Math.round(r.bottom + 10), right: Math.round(window.innerWidth - r.right) };
    }
  }
}
function toggleUser() {
  showQuick.value = false;
  showNotifications.value = false;
  showUser.value = !showUser.value;
  if (showUser.value && userBtn.value) {
    const r = userBtn.value.getBoundingClientRect();
    userPos.value = { top: Math.round(r.bottom + 10), right: Math.round(window.innerWidth - r.right) };
  }
}
const notifBtn = ref<HTMLElement | null>(null);
const notifPos = ref({ top: 0, right: 0 });
function openNotificationCenter() {
  showNotifications.value = false;
  go('user', 'notifications');
}
// 弹层中点击某条：客户端临时提醒（备忘提醒）点一下即视为已读并消角标；
// 服务端通知则进入通知中心页。
function onNotifClick(n: any) {
  if (n.clientOnly) { markReminderRead(n.id); return; }
  openNotificationCenter();
}
function onDocClick() { showQuick.value = false; showUser.value = false; showNotifications.value = false; }
watch(() => `${route.value.space}/${route.value.page}`, onDocClick);
onMounted(() => document.addEventListener('click', onDocClick));
onUnmounted(() => document.removeEventListener('click', onDocClick));
</script>

<template>
  <header class="topbar">
    <button class="icon-btn mobile-menu" @click="ui.mobileNav = !ui.mobileNav"><Icon name="menu" :size="20" /></button>
    <div class="top-title">
      <div class="crumb"><span>{{ spaceName }}</span><Icon name="chevronRight" :size="12" /><b>{{ route.space === 'admin' ? 'ADMIN' : 'MY SPACE' }}</b></div>
      <h2>{{ title }}</h2>
    </div>
    <div class="top-spacer" />

    <button class="top-search" @click="ui.searchOpen = true">
      <Icon name="search" /><span>{{ t('top.search') }}</span><kbd>⌘ K</kbd>
    </button>

    <div style="position:relative" @click.stop>
      <button ref="quickBtn" class="icon-btn" :title="t('top.quickAdd')" :class="{ active: showQuick }" @click="toggleQuick">
        <Icon name="plus" :size="19" />
      </button>
      <Teleport to="body">
        <div v-if="showQuick" class="popover quick-popover quick-popover-floating" :style="{ top: quickPos.top + 'px', right: quickPos.right + 'px' }" @click.stop>
          <div class="popover-title">{{ t('top.quickAdd') }}</div>
          <button class="menu-item" @click="quickCreate('vault')"><Icon name="key" />{{ t('nav.vault') }}</button>
          <button class="menu-item" @click="quickCreate('ledger')"><Icon name="wallet" />{{ t('nav.ledger') }}</button>
          <button class="menu-item" @click="quickCreate('notes')"><Icon name="note" />{{ t('nav.notes') }}</button>
          <template v-if="isAdmin()">
            <div class="menu-sep" />
            <button class="menu-item" @click="showQuick = false; go('admin', 'users')"><Icon name="userPlus" />{{ t('us.add') }}</button>
            <button class="menu-item" @click="showQuick = false; go('admin', 'backup')"><Icon name="backup" />{{ t('bk.create') }}</button>
          </template>
        </div>
      </Teleport>
    </div>

    <button class="icon-btn" :title="t('top.theme')" @click="cycleTheme"><Icon :name="themeIcon" /></button>

    <div style="position:relative" @click.stop>
      <button ref="notifBtn" class="icon-btn" :title="t('top.notifications')" :class="{ active: showNotifications }" @click="toggleNotifications">
        <Icon name="bell" :size="19" />
        <span v-if="totalUnread" class="notif-count">{{ totalUnread > 99 ? '99+' : totalUnread }}</span>
      </button>
      <Teleport to="body">
        <div v-if="showNotifications" class="popover notif-popover notif-popover-floating" :style="{ top: notifPos.top + 'px', right: notifPos.right + 'px' }" @click.stop>
          <div class="popover-title">
            {{ t('top.notifications') }}
            <span v-if="totalUnread" class="badge accent">{{ t('nt.unreadCount', { n: totalUnread }) }}</span>
          </div>
          <div v-if="!displayNotifications.length" class="notif-empty">{{ t('top.noNotifications') }}</div>
          <button v-for="n in displayNotifications" :key="n.id" class="notif-preview" :class="{ unread: !n.readAt }" @click="onNotifClick(n)">
            <span class="np-icon" :class="notificationTone(n)"><Icon :name="notificationIcon(n)" :size="15" /></span>
            <span class="np-main">
              <b>{{ notificationText(n, t) }}</b>
              <small>{{ n.actorName }} · {{ relativeTime(n.createdAt) }}</small>
            </span>
          </button>
          <div class="menu-sep" />
          <button class="menu-item" @click="openNotificationCenter"><Icon name="list" /> {{ t('nt.viewAll') }}</button>
        </div>
      </Teleport>
    </div>

    <div style="position:relative" @click.stop>
      <button ref="userBtn" class="top-avatar" @click="toggleUser">
        <Avatar :name="session.user?.displayName || '?'" :color="session.user?.avatarColor" :src="session.user?.avatar" />
      </button>
      <Teleport to="body">
        <div v-if="showUser" class="popover topbar-popover topbar-popover-floating" :style="{ top: userPos.top + 'px', right: userPos.right + 'px' }" @click.stop>
          <div class="menu-profile">
            <Avatar :name="session.user?.displayName || '?'" :color="session.user?.avatarColor" :src="session.user?.avatar" />
            <div class="mp-text">
              <b class="truncate">{{ session.user?.displayName }}</b>
              <span class="truncate">{{ session.user?.email || session.user?.username }}</span>
            </div>
          </div>
          <button class="menu-item" @click="showUser = false; go('user', 'profile')"><Icon name="user" />{{ t('nav.profile') }}</button>
          <button class="menu-item" @click="showUser = false; go('user', 'settings')"><Icon name="settings" />{{ t('nav.settings') }}</button>
          <div class="menu-sep" />
          <button class="menu-item" style="color:var(--red)" @click="showUser = false; signOut()"><Icon name="logout" />{{ t('c.logout') }}</button>
        </div>
      </Teleport>
    </div>
  </header>
</template>
