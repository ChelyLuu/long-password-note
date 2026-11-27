<script setup lang="ts">
import Icon from './Icon.vue';
defineProps<{ icon?: string; title?: string; hint?: string }>();
</script>

<template>
  <div class="empty">
    <div class="empty-icon"><Icon :name="icon || 'box'" :size="26" /></div>
    <h4>{{ title || '暂无数据' }}</h4>
    <p>{{ hint || '试试调整筛选条件，或新建一条记录' }}</p>
    <div class="mt-8"><slot /></div>
  </div>
</template>
