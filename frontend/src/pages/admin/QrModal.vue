<script setup lang="ts">
import { Modal } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import { otpauthUrl, qrSrc } from './totp'

defineProps<{ name: string; secret: string }>()
defineEmits<{ close: [] }>()
</script>

<template>
  <Modal open :title="t('adminStr.qr')" :width="350" :footer="null" @cancel="$emit('close')">
    <img class="totp-qr" :src="qrSrc(otpauthUrl(name, secret))" :alt="t('adminStr.qr')" width="300" height="300">
  </Modal>
</template>

<style scoped>
.totp-qr { display: block; max-width: 100%; height: auto; margin-inline: auto; }
</style>
