<script setup lang="ts">
import { Modal, type ButtonProps, type ModalProps } from 'ant-design-vue'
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
  wrapProps?: ModalProps['wrapProps']
  /** 只唸給報讀器聽的狀態；要用就從一開始給空字串 */
  liveText?: string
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
    :wrap-props="wrapProps"
    @ok="$emit('submit')"
    @cancel="$emit('cancel')"
  >
    <slot />
    <!-- 常駐：報讀器只唸已存在的 live region 裡的變動 -->
    <p v-if="liveText !== undefined" class="visually-hidden" role="status">{{ liveText }}</p>
  </Modal>
</template>

<style scoped>
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
</style>
