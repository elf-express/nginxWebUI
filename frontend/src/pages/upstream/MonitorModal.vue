<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { LinkOutlined } from '@ant-design/icons-vue'
import { Alert, Button, Input, Modal, Select, message } from 'ant-design-vue'
import { confirmAction } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { isMailLike, sendTestMail, SMTP_CARD_URL } from '../../shared/mail'
import { notifyError } from '../../shared/notify'
import { fetchMonitorSetting, saveMonitorSetting } from './api'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const visible = ref(false)
const submitting = ref(false)
const mail = ref('')
const monitor = ref<'true' | 'false'>('false')
const noRecipient = computed(() => !mail.value.trim())
const hint = computed(() => {
  if (noRecipient.value) return t('mailStr.noRecipientHint')
  return t(monitor.value === 'true' ? 'mailStr.upstreamHint' : 'mailStr.monitorOffHint')
})
let opener: Element | null = null

// 先讀設定：失敗（例如受限帳號）就只提示並關閉，不顯示對話框
watch(() => props.open, async (open, _, onCleanup) => {
  visible.value = false
  if (!open) return
  opener = document.activeElement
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
      notifyError(error)
    }
  })
}

function close() {
  if (!submitting.value) emit('close')
}

// 開啟動畫還沒跑完就關閉時 antd 不會還焦點；原按鈕已停用或不在畫面上就不還
function restoreFocus() {
  if (opener instanceof HTMLElement && opener.isConnected && !opener.matches(':disabled')) opener.focus()
}

async function submit() {
  if (submitting.value) return
  submitting.value = true
  try {
    // 後端會連收件人一起寫；視窗開著時卡片上的收件人可能已經改了
    mail.value = (await fetchMonitorSetting()).mail ?? ''
    await saveMonitorSetting(mail.value, monitor.value)
    message.success(t('commonStr.success'))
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
  <Modal :open="visible" :title="t('upstreamStr.upstreamMonitor')" :width="450" :after-close="restoreFocus" @cancel="close">
    <div :aria-busy="submitting ? 'true' : undefined">
      <div class="monitor-field">
        <label for="monitor-mail">{{ t('mailStr.recipient') }}</label>
        <Input id="monitor-mail" class="monitor-mail" :value="mail" readonly />
      </div>
      <div v-if="noRecipient" class="monitor-goto">
        <Button id="up-goto" type="link" class="monitor-link" :href="SMTP_CARD_URL" :disabled="submitting">
          <template #icon><LinkOutlined aria-hidden="true" /></template>{{ t('mailStr.goToCard') }}
        </Button>
      </div>
      <Alert id="up-hint" class="monitor-field" :type="noRecipient ? 'warning' : 'info'" show-icon role="status" :message="hint" />
      <div class="monitor-field">
        <label for="monitor-switch">{{ t('upstreamStr.upstreamMonitor') }}</label>
        <Select id="monitor-switch" v-model:value="monitor" :options="options()" :disabled="submitting" class="monitor-select" />
      </div>
    </div>
    <template #footer>
      <Button :disabled="submitting" @click="close">{{ t('commonStr.close') }}</Button>
      <Button id="up-test" :disabled="submitting" @click="testMail">{{ t('remoteStr.testMail') }}</Button>
      <Button type="primary" :loading="submitting" :aria-busy="submitting ? 'true' : undefined" @click="submit">{{ t('commonStr.submit') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.monitor-field { margin-bottom: 12px; }
.monitor-field label { display: block; margin-bottom: 4px; }
.monitor-mail { background: #F5F3EC; color: #52514E; cursor: default; }
.monitor-goto { margin: -4px 0 12px; }
.monitor-link { height: auto; min-height: 22px; padding: 0 4px; }
.monitor-select { width: 100%; }
</style>
