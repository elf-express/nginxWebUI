<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Input, Select, Space, message } from 'ant-design-vue'
import MailSettingModal from '../../shared/components/MailSettingModal.vue'
import OkModal from '../../shared/components/OkModal.vue'
import { confirmAction } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { isMailLike, sendTestMail } from '../../shared/mail'
import { notifyError } from '../../shared/notify'
import { fetchMonitorSetting, saveMonitorSetting } from './api'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const visible = ref(false)
const submitting = ref(false)
const mailOpen = ref(false)
const mail = ref('')
const monitor = ref<'true' | 'false'>('false')

// 先讀設定：失敗（例如受限帳號）就只提示並關閉，不顯示對話框
watch(() => props.open, async (open, _, onCleanup) => {
  visible.value = false
  mailOpen.value = false
  if (!open) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const data = await fetchMonitorSetting()
    if (!active) return
    mail.value = data.mail ?? ''
    monitor.value = data.upstreamMonitor === 'true' ? 'true' : 'false'
    visible.value = true
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })

function testMail() {
  confirmAction('remoteStr.testSend', async () => {
    if (!isMailLike(mail.value)) {
      message.warning(t('remoteStr.emailTips'))
      return
    }
    try {
      await sendTestMail(mail.value)
      message.success(t('remoteStr.sendSuccess'))
    } catch (error) {
      notifyError(error, 'loginStr.notPermission')
    }
  })
}

async function submit() {
  if (submitting.value) return
  submitting.value = true
  try {
    await saveMonitorSetting(mail.value, monitor.value)
    emit('saved')
    emit('close')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}

const options = () => [
  { value: 'false', label: t('commonStr.close') },
  { value: 'true', label: t('commonStr.open') },
]
</script>

<template>
  <OkModal :open="visible" :title="t('upstreamStr.upstreamMonitor')" :width="600" :submitting="submitting" @submit="submit" @cancel="emit('close')">
    <div class="monitor-field">
      <label for="monitor-mail">{{ t('remoteStr.email') }}</label>
      <Input id="monitor-mail" v-model:value="mail" :placeholder="t('remoteStr.mailMany')" />
    </div>
    <Space class="monitor-field">
      <Button @click="mailOpen = true">{{ t('remoteStr.setSmtp') }}</Button>
      <Button @click="testMail">{{ t('remoteStr.testMail') }}</Button>
    </Space>
    <div class="monitor-field">
      <label for="monitor-switch">{{ t('upstreamStr.upstreamMonitor') }}</label>
      <Select id="monitor-switch" v-model:value="monitor" :options="options()" class="monitor-select" />
    </div>
    <MailSettingModal :open="mailOpen" @saved="mailOpen = false" @close="mailOpen = false" />
  </OkModal>
</template>

<style scoped>
.monitor-field { display: block; margin-bottom: 12px; }
.monitor-field label { display: block; margin-bottom: 4px; }
.monitor-select { width: 100%; }
</style>
