<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { LinkOutlined } from '@ant-design/icons-vue'
import { Alert, Button, Input, Modal } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { fetchNginxStatus, SMTP_CARD_URL } from '../../shared/mail'
import { enableHa } from './haApi'
import type { RemoteRow } from './types'

const props = defineProps<{ open: boolean; row: RemoteRow | null; mailMissing: boolean }>()
const emit = defineEmits<{ close: []; enabled: [] }>()

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/

const vip = ref('')
const invalid = ref(false)
const error = ref('')
const cleared = ref(false)
const busy = ref(false)
const composing = ref(false)
const recipients = ref('')
const errorBox = ref<HTMLElement | null>(null)
const progressBox = ref<HTMLElement | null>(null)
/** 每次開窗或關窗遞增；請求回來時不同，代表送出它的視窗已經不在 */
let session = 0

const focusField = () => nextTick(() => document.getElementById('ha-vip')?.focus())

function clearNotices() {
  invalid.value = false
  error.value = ''
  cleared.value = false
}

watch(() => props.open, open => {
  session++
  busy.value = false
  if (!open) return
  vip.value = ''
  composing.value = false
  clearNotices()
  void focusField()
}, { immediate: true })

watch(() => props.open && !props.mailMissing, async (wanted, _, onCleanup) => {
  recipients.value = ''
  if (!wanted) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const { mail } = await fetchNginxStatus()
    if (active) recipients.value = mail.trim()
  } catch {
    // 收件人只供參考，讀不到就不顯示，照樣可以啟用
  }
}, { immediate: true })

function edit(value: string) {
  vip.value = value
  if (!invalid.value && !error.value) return
  clearNotices()
  cleared.value = true
}

async function submit() {
  if (busy.value || !props.row) return
  clearNotices()
  const address = vip.value.trim()
  if (!IPV4.test(address)) {
    invalid.value = true
    return focusField()
  }
  const current = session
  busy.value = true
  void nextTick(() => progressBox.value?.focus())
  try {
    await enableHa(props.row.id, address)
    // 視窗換了也要通知：後端狀態已變，父層要重讀
    emit('enabled')
    if (current === session) emit('close')
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (current !== session || e instanceof SessionExpiredError) return
    error.value = (e instanceof ApiError && e.message) || t('remoteStr.haFailed')
    void nextTick(() => errorBox.value?.focus())
  } finally {
    if (current === session) busy.value = false
  }
}

function onEnter(event: KeyboardEvent) {
  // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
  if (composing.value || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void submit()
}

// 取消鈕、右上角 X、Esc 與點遮罩都走這裡
function cancel() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <Modal
    :open="open" :title="t('remoteStr.haEnableFor', row?.descr || row?.ip || '')" :width="520" :focus-trigger-after-close="false"
    :ok-text="t('remoteStr.haEnable')" :cancel-text="t('remoteStr.haCancel')"
    :confirm-loading="busy" :cancel-button-props="{ disabled: busy }" @ok="submit" @cancel="cancel"
  >
    <div class="ha-fields" :aria-busy="busy" @compositionstart="composing = true" @compositionend="composing = false">
      <Alert v-if="mailMissing" id="ha-mail" type="warning" show-icon role="status" :message="t('remoteStr.haMail')">
        <template #action>
          <Button id="ha-goto" type="link" class="ha-goto" :href="SMTP_CARD_URL" :disabled="busy">
            <template #icon><LinkOutlined aria-hidden="true" /></template>{{ t('mailStr.goToCard') }}
          </Button>
        </template>
      </Alert>
      <Alert v-else-if="recipients" id="ha-mail" type="info" show-icon role="status" :message="t('mailStr.recipientIs', recipients)" />
      <dl class="ha-node"><dt>{{ t('remoteStr.haStandby') }}</dt><dd>{{ row?.ip }}</dd></dl>
      <label for="ha-vip">{{ t('remoteStr.haVip') }}</label>
      <Input
        id="ha-vip" :value="vip" :readonly="busy" autocomplete="off" :placeholder="t('remoteStr.haPlaceholder')"
        :status="invalid ? 'error' : undefined" :aria-invalid="invalid ? 'true' : undefined"
        :aria-describedby="invalid ? 'ha-vip-hint ha-vip-error' : 'ha-vip-hint'"
        @update:value="edit" @keydown.enter="onEnter"
      />
      <p id="ha-vip-hint" class="ha-hint">{{ t('remoteStr.haHint') }}</p>
      <p v-if="invalid" id="ha-vip-error" class="ha-error" role="alert">{{ t('remoteStr.haFormat') }}</p>
      <div v-if="error" ref="errorBox" tabindex="-1"><Alert type="error" show-icon role="alert" :message="error" /></div>
    </div>
    <!-- 常駐：報讀器只唸已存在的 live region 裡的變動；放在 aria-busy 外面，否則可能等到結束才唸 -->
    <div ref="progressBox" class="ha-live" role="status" tabindex="-1">
      <Alert v-if="busy" type="info" show-icon role="presentation" :message="t('remoteStr.haChecking')" />
      <Alert v-else-if="cleared" type="info" show-icon role="presentation" :message="t('remoteStr.haCleared')" />
    </div>
  </Modal>
</template>

<style scoped>
.ha-fields { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.ha-node { display: flex; gap: 12px; margin: 0; }
.ha-node dt, .ha-hint { color: #52514E; }
.ha-node dd, .ha-hint, .ha-error { margin: 0; }
.ha-goto { height: auto; min-height: 22px; padding: 0 4px; }
.ha-error { color: #C73E3E; }
.ha-live { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); margin-top: 8px; }
/* 沒有內容時不佔高度與間距；display: none 會讓它離開無障礙樹 */
.ha-live:empty { position: absolute; }
</style>
