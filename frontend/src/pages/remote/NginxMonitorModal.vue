<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Input, Select, Space, message } from 'ant-design-vue'
import MailSettingModal from '../../shared/components/MailSettingModal.vue'
import OkModal from '../../shared/components/OkModal.vue'
import { confirmAction } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { isMailLike, sendTestMail } from '../../shared/mail'
import { notifyError } from '../../shared/notify'
import { fetchNginxStatus, saveNginxStatus } from './opsApi'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const visible = ref(false)
const busy = ref(false)
const testing = ref(false)
const mailOpen = ref(false)
const mail = ref('')
const monitor = ref<'true' | 'false'>('false')
const options = [
  { value: 'false', label: t('commonStr.close') },
  { value: 'true', label: t('commonStr.open') },
]

watch(() => props.open, async (open, _, onCleanup) => {
  visible.value = false
  mailOpen.value = false
  if (!open) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const status = await fetchNginxStatus()
    if (!active) return
    mail.value = status.mail
    monitor.value = status.monitor ? 'true' : 'false'
    visible.value = true
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })

function testMail() {
  confirmAction('remoteStr.testSend', async () => {
    if (testing.value) return
    if (!isMailLike(mail.value)) {
      message.warning(t('remoteStr.emailTips'))
      return
    }
    testing.value = true
    try {
      await sendTestMail(mail.value)
      message.success(t('remoteStr.sendSuccess'))
    } finally {
      testing.value = false
    }
  })
}

async function submit() {
  if (busy.value) return
  const recipient = mail.value.trim()
  const enabled = monitor.value === 'true'
  if (enabled && !isMailLike(recipient)) {
    message.warning(t('remoteStr.emailTips'))
    return
  }
  busy.value = true
  try {
    await saveNginxStatus(recipient, enabled)
    emit('close')
  } catch (error) {
    notifyError(error)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <OkModal
    :open="visible" :title="t('remoteStr.nginxMonitor')" :width="650" :submitting="busy"
    @submit="submit" @cancel="!busy && emit('close')"
  >
    <div class="monitor-field">
      <label for="monitor-mail">{{ t('remoteStr.email') }}</label>
      <Input id="monitor-mail" v-model:value="mail" :placeholder="t('remoteStr.mailMany')" />
    </div>
    <Space class="monitor-actions">
      <Button @click="mailOpen = true">{{ t('remoteStr.setSmtp') }}</Button>
      <Button :loading="testing" @click="testMail">{{ t('remoteStr.testMail') }}</Button>
    </Space>
    <div class="monitor-field">
      <label for="monitor-switch">{{ t('remoteStr.nginxMonitor') }}</label>
      <Select id="monitor-switch" v-model:value="monitor" :options="options" class="monitor-select" />
    </div>
    <MailSettingModal :open="mailOpen" @saved="mailOpen = false" @close="mailOpen = false" />
  </OkModal>
</template>

<style scoped>
.monitor-field, .monitor-actions { margin-bottom: 12px; }
.monitor-field label { display: block; margin-bottom: 4px; }
.monitor-select { width: 100%; }
</style>
