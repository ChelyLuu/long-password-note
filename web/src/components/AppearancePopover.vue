<script setup lang="ts">
import { computed } from 'vue';
import Icon from './Icon.vue';
import { ACCENTS, ui, setTheme, setAccent, setLang, setDensity, setGlass } from '../state';
import { systemTheme } from '../systemTheme';
import { LOCALE_META, t } from '../locales';

// compact：移动端登录页使用，高度压缩为原来的一半，并跟随按钮下方展开，避免遮住触发按钮
const props = withDefaults(defineProps<{ compact?: boolean; pos?: { top: number; right: number } | null }>(), { compact: false, pos: null });
const emit = defineEmits<{ close: [] }>();
// 提供 pos 时：Teleport 到 body 并 fixed 定位，脱离顶栏 Backdrop Root，修复菜单背景透明
const floatingStyle = computed(() => props.pos ? { position: 'fixed' as const, top: props.pos.top + 'px', right: props.pos.right + 'px', left: 'auto' } : {});

const themes = [
  { key: 'light', icon: 'sun' },
  { key: 'dark', icon: 'moon' },
  { key: 'system', icon: 'system' }
] as const;
</script>

<template>
  <Teleport to="body" :disabled="!pos">
  <div class="popover appearance" :class="{ compact, floating: !!pos }" :style="floatingStyle" @click.stop>
    <button v-if="compact" type="button" class="ap-close" :title="t('c.cancel')" :aria-label="t('c.cancel')" @click="emit('close')">
      <Icon name="x" :size="14" />
    </button>
    <div class="ap-scroll">
    <div class="popover-title">{{ t('c.theme') }}</div>
    <div class="popover-section">
      <div class="segmented" style="width:100%">
        <button v-for="item in themes" :key="item.key" style="flex:1;justify-content:center"
          :class="{ active: ui.theme === item.key }" @click="setTheme(item.key)">
          <Icon :name="item.icon" :size="15" /> {{ t('c.' + item.key) }}
        </button>
      </div>
      <div class="field-hint mt-8">{{ t('c.systemThemeDetected') }}：{{ systemTheme === 'dark' ? t('c.dark') : t('c.light') }}</div>
    </div>
    <div class="menu-sep" />
    <div class="popover-title">{{ t('c.language') }}</div>
    <button v-for="(meta, code) in LOCALE_META" :key="code" class="menu-item" :class="{ active: ui.lang === code }" @click="setLang(code)">
      <span style="width:20px;text-align:center;font-size:11px;font-weight:700;color:var(--text-3)">{{ meta.short }}</span>
      {{ meta.name }}
      <Icon v-if="ui.lang === code" name="check" class="check" />
    </button>
    <div class="menu-sep" />
    <div class="popover-title">{{ t('c.accent') }}</div>
    <div class="accent-grid">
      <button v-for="a in ACCENTS" :key="a.value" class="accent-item" :class="{ active: ui.accent.toLowerCase() === a.value }"
        :title="a.name" @click="setAccent(a.value)">
        <i :style="{ background: a.value }" />
        <Icon v-if="ui.accent.toLowerCase() === a.value" name="check" />
      </button>
    </div>
    <label class="menu-item">
      <Icon name="palette" /> {{ t('c.custom') }}
      <input type="color" :value="ui.accent" style="margin-left:auto;width:34px;height:24px;border:0;background:transparent;cursor:pointer"
        @input="setAccent(($event.target as HTMLInputElement).value)" />
    </label>
    <div class="menu-sep" />
    <div class="popover-title">{{ t('set.density') }}</div>
    <div class="popover-section">
      <div class="segmented" style="width:100%">
        <button style="flex:1;justify-content:center" :class="{ active: ui.density === 'comfortable' }" @click="setDensity('comfortable')">{{ t('set.comfortable') }}</button>
        <button style="flex:1;justify-content:center" :class="{ active: ui.density === 'compact' }" @click="setDensity('compact')">{{ t('set.compact') }}</button>
      </div>
    </div>
    <div class="menu-sep" />
    <div class="popover-title">{{ t('set.glass') }}</div>
    <div class="popover-section">
      <div class="segmented" style="width:100%">
        <button style="flex:1;justify-content:center" :class="{ active: ui.glass === 'on' }" @click="setGlass('on')">{{ t('set.glassOn') }}</button>
        <button style="flex:1;justify-content:center" :class="{ active: ui.glass === 'off' }" @click="setGlass('off')">{{ t('set.glassOff') }}</button>
      </div>
      <div class="field-hint mt-8">{{ t('set.glassHint') }}</div>
    </div>
    </div>
  </div>
  </Teleport>
</template>
<style scoped>
.popover.appearance { padding-right: 2px; }
.appearance { position: absolute; right: 0; top: calc(100% + 10px); width: min(288px, calc(100vw - 24px)); max-height: min(76dvh, 640px); overflow: hidden; display: flex; flex-direction: column; }
/* 滚动放在内层，滚动条贴紧面板右侧边缘 */
.ap-scroll { min-height: 0; overflow-y: auto; padding-right: 0; }
.ap-scroll::-webkit-scrollbar { width: 6px; }
.ap-scroll::-webkit-scrollbar-track { background: transparent; }
.ap-scroll::-webkit-scrollbar-thumb { background: var(--scroll-thumb); border-radius: 6px; }
/* 桌面登录页：从顶部工具栏下展，限制高度使弹层整体留在视口内，滚动只发生在弹层内部 */
@media (min-width: 901px) {
  .login-panel .appearance { max-height: min(60dvh, 520px); }
}
@media (max-width: 900px) {
  .appearance { position: fixed; left: 12px; right: 12px; top: 74px; width: auto; max-height: calc(100dvh - 90px); }
  /* 登录页移动端：从操作栏下方向下展开（不再盖住触发按钮），高度减半，内容在面板内滚动 */
  .appearance.compact {
    position: absolute;
    left: auto;
    right: 0;
    top: calc(100% + 8px);
    width: min(288px, calc(100vw - 56px));
    max-height: calc((100dvh - 90px) / 2);
  }
}
.ap-close { position: absolute; top: 7px; right: 7px; z-index: 2; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 9px; background: transparent; color: var(--text-3); cursor: pointer; transition: background .14s, color .14s; }
.ap-close:hover, .ap-close:active { background: var(--surface-3); color: var(--text); }
/* floating：已 Teleport 到 body，改 fixed，位置由触发按钮计算（脱离顶栏，背景模糊正常生效） */
.appearance.floating { position: fixed; z-index: 90; }
@media (min-width: 901px) { .appearance.floating { max-height: min(60dvh, 520px); } }
</style>
