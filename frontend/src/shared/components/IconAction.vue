<script setup lang="ts">
import type { Component } from 'vue'
import { Button, Tooltip } from 'ant-design-vue'

// 根元素是 Tooltip，data-action 等屬性要落在按鈕上
defineOptions({ inheritAttrs: false })
defineProps<{ icon: Component; label: string; danger?: boolean; disabled?: boolean; loading?: boolean }>()
const emit = defineEmits<{ click: [] }>()
</script>

<template>
  <!-- key：停用時 antd 會換掉按鈕元素，舊按鈕收不到 mouseleave；整個重建，提示才不會卡在畫面上 -->
  <Tooltip :key="String(!!disabled)" :title="label" :trigger="['hover', 'focus']">
    <Button
      v-bind="$attrs" class="icon-action" :aria-label="label"
      :danger="danger" :disabled="disabled" :loading="loading" @click="emit('click')"
    >
      <template #icon><component :is="icon" aria-hidden="true" /></template>
    </Button>
  </Tooltip>
</template>

<style scoped>
.ant-btn.icon-action { flex: none; width: 30px; height: 30px; padding: 0; border-radius: 6px; font-size: 15px; vertical-align: top; }
/* antd 會把只有圖示的內容放大 1.143 倍，取消才是 15px */
.ant-btn.icon-action :deep(> span) { transform: none; }
.ant-btn.icon-action:disabled { opacity: 0.32; }
</style>
