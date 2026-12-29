<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { Alert, Input, Modal } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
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
const errorBox = ref<HTMLElement | null>(null)

const focusField = () => nextTick(() => document.getElementById('ha-vip')?.focus())

function clearNotices() {
  invalid.value = false
  error.value = ''
  cleared.value = false
}

watch(() => props.open, open => {
  if (!open) return
  vip.value = ''
  composing.value = false
  clearNotices()
  void focusField()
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
  busy.value = true
  try {
    await enableHa(props.row.id, address)
    emit('enabled')
    emit('close')
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (e instanceof SessionExpiredError) return
    error.value = (e instanceof ApiError && e.message) || t('remoteStr.haFailed')
    void nextTick(() => errorBox.value?.focus())
  } finally {
    busy.value = false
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
    :open="open" :title="t('remoteStr.haEnableFor', row?.descr || row?.ip || '')" :width="520"
    :ok-text="t('remoteStr.haEnable')" :cancel-text="t('remoteStr.haCancel')"
    :confirm-loading="busy" :cancel-button-props="{ disabled: busy }" @ok="submit" @cancel="cancel"
  >
    <div class="ha-fields" :aria-busy="busy" @compositionstart="composing = true" @compositionend="composing = false">
      <dl class="ha-node"><dt>{{ t('remoteStr.haStandby') }}</dt><dd>{{ row?.ip }}</dd></dl>
      <Alert v-if="mailMissing" type="info" show-icon role="note" :message="t('remoteStr.haMail')" />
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
      <Alert v-if="cleared" type="info" show-icon role="status" :message="t('remoteStr.haCleared')" />
      <Alert v-if="busy" type="info" show-icon role="status" :message="t('remoteStr.haChecking')" />
    </div>
  </Modal>
</template>

<style scoped>
.ha-fields { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.ha-node { display: flex; gap: 12px; margin: 0; }
.ha-node dt, .ha-hint { color: rgba(0, 0, 0, .65); }
.ha-node dd, .ha-hint, .ha-error { margin: 0; }
.ha-error { color: #cf1322; }
</style>
