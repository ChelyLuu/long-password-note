<script setup lang="ts">
import Icon from './Icon.vue';
import { confirmState, resolveConfirm } from '../state';
import { t } from '../locales';
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="confirmState.open" class="mask confirm-mask" @mousedown.self="resolveConfirm(false)">
        <div class="modal narrow">
          <div class="modal-body" style="padding-top:26px;text-align:center">
            <div style="width:52px;height:52px;margin:0 auto 16px;display:grid;place-items:center;border-radius:16px"
              :style="{ background: confirmState.danger ? 'rgb(var(--red-rgb) / .12)' : 'rgb(var(--accent-rgb) / .12)', color: confirmState.danger ? 'var(--red)' : 'var(--accent)' }">
              <Icon :name="confirmState.danger ? 'alert' : 'help'" :size="25" />
            </div>
            <h3 style="font-size:16.5px;font-weight:720">{{ confirmState.title }}</h3>
            <p v-if="confirmState.message" style="margin-top:9px;font-size:12.8px;line-height:1.7;color:var(--text-2)">{{ confirmState.message }}</p>
            <p v-if="confirmState.danger" style="margin-top:8px;font-size:11.5px;color:var(--text-3)">{{ t('c.cannotUndo') }}</p>
          </div>
          <div class="modal-foot" style="justify-content:center">
            <button class="btn" @click="resolveConfirm(false)">{{ t('c.cancel') }}</button>
            <button class="btn" :class="confirmState.danger ? 'danger-solid' : 'primary'" @click="resolveConfirm(true)">{{ confirmState.confirmText }}</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
