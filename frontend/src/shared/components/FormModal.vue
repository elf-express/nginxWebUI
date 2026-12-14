<script setup lang="ts">
import { Modal } from 'ant-design-vue'
import { t } from '../i18n'

withDefaults(defineProps<{
  open: boolean
  title: string
  submitting: boolean
  width?: number
}>(), { width: 520 })
defineEmits<{ submit: []; cancel: [] }>()
</script>

<template>
  <Modal
    :open="open"
    :title="title"
    :width="width"
    :confirm-loading="submitting"
    :ok-text="t('commonStr.submit')"
    :cancel-text="t('commonStr.close')"
    @ok="$emit('submit')"
    @cancel="$emit('cancel')"
  >
    <slot />
  </Modal>
</template>
