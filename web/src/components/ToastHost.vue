<script setup lang="ts">
import Icon from './Icon.vue';
import { ui } from '../state';
</script>

<template>
  <Teleport to="body">
    <div class="toast-host">
      <TransitionGroup name="toast">
        <div v-for="item in ui.toasts" :key="item.id" class="toast" :class="item.type">
          <Icon :name="item.type === 'success' ? 'checkCircle' : item.type === 'error' ? 'xCircle' : 'info'" :size="17" />
          <span>{{ item.text }}</span>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
<style scoped>
.toast-enter-active, .toast-leave-active { transition: .22s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateX(24px); }
</style>
