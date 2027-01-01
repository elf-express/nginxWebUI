<script setup lang="ts">
import { Modal, type ButtonProps } from 'ant-design-vue'
import { t } from '../i18n'

withDefaults(defineProps<{
  open: boolean
  title: string
  submitting: boolean
  width?: number
  okText?: string
  cancelText?: string
  okButtonProps?: ButtonProps
  cancelButtonProps?: ButtonProps
}>(), { width: 520 })
defineEmits<{ submit: []; cancel: [] }>()
</script>

<template>
  <Modal
    :open="open"
    :title="title"
    :width="width"
    :confirm-loading="submitting"
    :ok-text="okText ?? t('commonStr.submit')"
    :cancel-text="cancelText ?? t('commonStr.close')"
    :ok-button-props="okButtonProps"
    :cancel-button-props="cancelButtonProps"
    @ok="$emit('submit')"
    @cancel="$emit('cancel')"
  >
    <slot />
  </Modal>
</template>
