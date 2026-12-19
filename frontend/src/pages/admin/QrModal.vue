<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Modal, Spin } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchTotpSecret } from './api'

const props = defineProps<{ id: string; name: string }>()
const emit = defineEmits<{ close: [] }>()
const secret = ref<{ key: string; qr: string }>()
let unmounted = false

onBeforeUnmount(() => { unmounted = true })

onMounted(async () => {
  try {
    secret.value = await fetchTotpSecret(props.id)
  } catch (error) {
    if (unmounted) return
    notifyError(error)
    emit('close')
  }
})
</script>

<template>
  <Modal open :title="t('adminStr.qr')" :width="350" :footer="null" @cancel="$emit('close')">
    <template v-if="secret">
      <img class="totp-qr" :src="secret.qr" :alt="t('adminStr.qr')" width="300" height="300">
      <p class="totp-secret">{{ t('adminStr.privateKey') }}: {{ secret.key }}</p>
    </template>
    <Spin v-else />
  </Modal>
</template>

<style scoped>
.totp-qr { display: block; max-width: 100%; height: auto; margin-inline: auto; }
.totp-secret { overflow-wrap: anywhere; }
</style>
