<script setup lang="ts">
import { Modal } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import { APP_QR, qrSrc } from './totp'

defineEmits<{ close: [] }>()
</script>

<template>
  <Modal open :title="t('adminStr.downApk')" :width="600" :footer="null" @cancel="$emit('close')">
    <div class="download-options">
      <figure v-for="(link, platform) in APP_QR" :key="platform">
        <img :src="qrSrc(link)" :alt="t('adminStr.' + platform)" width="200" height="200">
        <figcaption>{{ t('adminStr.' + platform) }}</figcaption>
      </figure>
    </div>
  </Modal>
</template>

<style scoped>
.download-options { display: flex; flex-wrap: wrap; justify-content: center; gap: 24px; }
figure { margin: 0; text-align: center; }
img { max-width: 100%; height: auto; }
</style>
