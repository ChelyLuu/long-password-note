<script setup lang="ts">
import Icon from './Icon.vue';
const props = defineProps<{
  icon: string; label: string; value: string | number; hint?: string;
  trend?: string; trendTitle?: string; down?: boolean;
  tone?: 'accent' | 'green' | 'red' | 'amber' | 'blue';
  clickable?: boolean; primary?: boolean; loading?: boolean; smallValue?: boolean;
}>();
const emit = defineEmits<{ (e: 'click'): void }>();
function onClick() { if (props.clickable && !props.loading) emit('click'); }
</script>

<template>
  <div class="stat" :class="['tone-' + (tone || 'accent'), { 'is-clickable': clickable, 'is-primary': primary }]"
       :role="clickable ? 'button' : undefined" :tabindex="clickable ? 0 : undefined"
       @click="onClick" @keydown.enter.prevent="onClick" @keydown.space.prevent="onClick">
    <div class="stat-head">
      <div class="stat-icon" :class="tone && tone !== 'accent' ? tone : ''"><Icon :name="icon" :size="18" /></div>
      <span v-if="trend && !loading" class="stat-trend" :class="{ down }" :title="trendTitle || trend">{{ trend }}</span>
    </div>
    <template v-if="loading">
      <div class="skeleton" style="width:62%;height:26px;margin-top:15px" />
      <div class="skeleton" style="width:46%;height:12px;margin-top:10px" />
      <div class="skeleton" style="width:74%;height:10px;margin-top:9px" />
    </template>
    <template v-else>
      <div class="stat-value" :class="{ 'is-small': smallValue }">{{ value }}</div>
      <div class="stat-label">{{ label }}</div>
      <div v-if="hint" class="stat-hint">{{ hint }}</div>
    </template>
  </div>
</template>
