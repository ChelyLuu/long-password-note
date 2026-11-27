<script setup lang="ts">
import { ref, reactive, watch, nextTick } from 'vue';
import Icon from './Icon.vue';
import { api } from '../api';
import { ui, go, isAdmin, PAGE_KEYS } from '../state';
import { t } from '../locales';
import { debounce, money } from '../utils/format';

const query = ref('');
const inputEl = ref<HTMLInputElement | null>(null);
const busy = ref(false);
const found = reactive({ vault: [] as any[], notes: [] as any[], ledger: [] as any[] });

const pages = [
  { space: 'user', page: 'home', icon: 'home' }, { space: 'user', page: 'vault', icon: 'key' },
  { space: 'user', page: 'ledger', icon: 'wallet' },   { space: 'user', page: 'notes', icon: 'note' },
  { space: 'user', page: 'shares', icon: 'share' }, { space: 'user', page: 'friends', icon: 'users' },
  { space: 'user', page: 'notifications', icon: 'bell' },
  { space: 'user', page: 'profile', icon: 'user' }, { space: 'user', page: 'settings', icon: 'settings' },
  { space: 'admin', page: 'overview', icon: 'dashboard' }, { space: 'admin', page: 'users', icon: 'users' },
  { space: 'admin', page: 'audit', icon: 'audit' }, { space: 'admin', page: 'backup', icon: 'backup' },
  { space: 'admin', page: 'system', icon: 'server' }
].filter((p) => p.space === 'user' || isAdmin());

const pageResults = () => {
  const q = query.value.trim().toLowerCase();
  const list = pages.filter((p) => !q || t(PAGE_KEYS[p.page]).toLowerCase().includes(q) || p.page.includes(q));
  return list.slice(0, q ? 6 : 8);
};

const search = debounce(async () => {
  const q = query.value.trim();
  if (!q) { found.vault = []; found.notes = []; found.ledger = []; return; }
  busy.value = true;
  try {
    const [v, n, l] = await Promise.all([
      api<any[]>(`/api/vault?q=${encodeURIComponent(q)}`),
      api<any[]>(`/api/notes?q=${encodeURIComponent(q)}`),
      api<any[]>(`/api/ledger?q=${encodeURIComponent(q)}`)
    ]);
    found.vault = v.slice(0, 4); found.notes = n.slice(0, 4); found.ledger = l.slice(0, 4);
  } catch { /* 离线时只显示页面结果 */ }
  busy.value = false;
}, 260);

watch(query, search);
watch(() => ui.searchOpen, async (open) => {
  if (open) { query.value = ''; found.vault = []; found.notes = []; found.ledger = []; await nextTick(); inputEl.value?.focus(); }
});
function jump(space: 'user' | 'admin', page: string) { ui.searchOpen = false; go(space, page); }
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="ui.searchOpen" class="mask" style="align-items:flex-start;padding-top:9vh" @mousedown.self="ui.searchOpen = false">
        <div class="modal gs-modal" style="width:min(100%,620px)">
          <div style="display:flex;align-items:center;gap:11px;padding:16px 18px;border-bottom:1px solid var(--border)">
            <Icon name="search" :size="19" style="color:var(--text-3)" />
            <input ref="inputEl" v-model="query" style="flex:1;min-width:0;border:0;outline:0;background:transparent;font-size:15px" :placeholder="t('top.search')" />
            <button class="btn sm ghost" @click="ui.searchOpen = false">ESC</button>
          </div>
          <div class="modal-body" style="max-height:56vh;padding:10px 12px 14px">
            <div class="popover-title" style="padding:8px 10px">{{ t('nav.main') }} / {{ t('nav.manage') }}</div>
            <button v-for="p in pageResults()" :key="p.space + p.page" class="menu-item" style="height:40px" @click="jump(p.space as any, p.page)">
              <Icon :name="p.icon" /><span>{{ t(PAGE_KEYS[p.page]) }}</span>
              <span style="margin-left:auto;font-size:10.5px;color:var(--text-3)">{{ p.space === 'admin' ? 'ADMIN' : '' }}</span>
              <Icon name="chevronRight" :size="14" style="margin-left:6px;color:var(--text-3)" />
            </button>

            <template v-if="query.trim()">
              <div class="menu-sep" />
              <div class="popover-title" style="padding:8px 10px">{{ t('nav.vault') }} · {{ t('nav.notes') }} · {{ t('nav.ledger') }}</div>
              <button v-for="v in found.vault" :key="v.id" class="menu-item" style="height:40px" @click="jump('user', 'vault')">
                <Icon name="key" /> <span class="truncate">{{ v.title }}</span>
                <span style="margin-left:auto;font-size:11px;color:var(--text-3)" class="truncate">{{ v.username }}</span>
              </button>
              <button v-for="n in found.notes" :key="n.id" class="menu-item" style="height:40px" @click="jump('user', 'notes')">
                <Icon name="note" /> <span class="truncate">{{ n.title }}</span>
              </button>
              <button v-for="l in found.ledger" :key="l.id" class="menu-item" style="height:40px" @click="jump('user', 'ledger')">
                <Icon name="wallet" /> <span class="truncate">{{ l.note || l.category }}</span>
                <span style="margin-left:auto;font-size:11px;color:var(--text-3)">{{ money(l.amount) }}</span>
              </button>
              <div v-if="busy" class="dim fs-12" style="padding:10px">{{ t('c.loading') }}</div>
              <div v-else-if="!found.vault.length && !found.notes.length && !found.ledger.length" class="dim fs-12" style="padding:10px">{{ t('c.empty') }}</div>
            </template>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
