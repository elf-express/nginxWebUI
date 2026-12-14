<script setup lang="ts">
import { Button, Modal } from 'ant-design-vue'
import { t } from '../i18n'
import { okLabel } from '../okLabel'

// 舊頁按鈕是「確定」（commonStr.ok）的對話框；「提交」的對話框用 FormModal
withDefaults(defineProps<{
  open: boolean
  title: string
  submitting: boolean
  width?: number
}>(), { width: 520 })
defineEmits<{ submit: []; cancel: [] }>()
</script>

<template>
  <Modal :open="open" :title="title" :width="width" @cancel="$emit('cancel')">
    <slot />
    <template #footer>
      <Button type="primary" :loading="submitting" @click="$emit('submit')">{{ okLabel() }}</Button>
      <Button @click="$emit('cancel')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>
