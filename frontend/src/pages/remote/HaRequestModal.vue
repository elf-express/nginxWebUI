<script lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { t } from '../../shared/i18n'
import type { HaResult } from './haApi'
import type { HaIps, HaStatus } from './types'

export const HA_IP_KEYS = ['primaryIp', 'standbyIp', 'vip'] as const
export const HA_IP_LABELS = { primaryIp: 'remoteStr.haPrimaryIp', standbyIp: 'remoteStr.haStandbyIp', vip: 'remoteStr.haVip' }

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/

/** 兩台的視窗共用：三個位址的輸入、檢查、送出與關閉 */
export function useHaIps(options: {
  open: () => boolean
  /** 欄位 id 的開頭，後面接 HA_IP_KEYS */
  prefix: string
  /** 每次開窗帶入的值 */
  initial: () => HaIps
  send: (ips: HaIps) => Promise<HaResult>
  /** 被拒絕而且沒有指出欄位時，是否留在視窗裡顯示原因 */
  staysWhenRefused: boolean
  done: (result: HaResult) => void
  close: () => void
}) {
  const ips = ref<HaIps>({ primaryIp: '', standbyIp: '', vip: '' })
  const errors = ref<Partial<HaIps>>({})
  const reason = ref('')
  /** 改掉最後一個錯誤之後，提醒要再送出一次 */
  const cleared = ref(false)
  const busy = ref(false)
  const composing = ref(false)
  const reasonBox = ref<HTMLElement | null>(null)
  const progressBox = ref<HTMLElement | null>(null)
  const ready = computed(() => HA_IP_KEYS.every(key => ips.value[key].trim() && !errors.value[key]))
  /** 每次開窗或關窗遞增；請求回來時不同，代表送出它的視窗已經不在 */
  let session = 0
  let trigger: HTMLElement | null = null

  const focusField = (key?: keyof HaIps) => nextTick(() => document.getElementById(`${options.prefix}-${key}`)?.focus())
  const firstError = () => HA_IP_KEYS.find(key => errors.value[key])

  watch(options.open, open => {
    session++
    busy.value = false
    if (!open) {
      void nextTick(() => trigger?.focus())
      return
    }
    trigger = document.activeElement as HTMLElement | null
    ips.value = options.initial()
    errors.value = {}
    reason.value = ''
    cleared.value = false
    composing.value = false
    void focusField(HA_IP_KEYS.find(key => !ips.value[key]))
  }, { immediate: true })

  function edit(key: keyof HaIps, value: string) {
    ips.value[key] = value
    const wrong = !!firstError() || !!reason.value
    delete errors.value[key]
    reason.value = ''
    if (wrong) cleared.value = !firstError()
  }

  async function submit() {
    if (busy.value || !ready.value) return
    reason.value = ''
    cleared.value = false
    const values = { ...ips.value }
    for (const key of HA_IP_KEYS) {
      values[key] = values[key].trim()
      if (!IPV4.test(values[key])) errors.value[key] = t('remoteStr.haFormat')
    }
    if (firstError()) return focusField(firstError())
    const current = session
    busy.value = true
    void nextTick(() => progressBox.value?.focus())
    const result = await options.send(values)
    // 視窗換了也要通知：後端狀態可能已變，父層要重讀
    if (result.kind !== 'expired') options.done(result)
    if (current !== session) return
    busy.value = false
    if (result.kind === 'expired') return
    if (result.kind !== 'refused') return options.close()
    for (const key of HA_IP_KEYS) if (result.fields[key]) errors.value[key] = result.fields[key]
    const field = firstError()
    if (!field && !options.staysWhenRefused) return options.close()
    // 後端把同一句放在 msg 和欄位時只顯示一次
    if (!Object.values(errors.value).includes(result.msg)) reason.value = result.msg || (field ? '' : t('remoteStr.haFailed'))
    if (field) return focusField(field)
    void nextTick(() => reasonBox.value?.focus())
  }

  function onEnter(event: KeyboardEvent) {
    // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
    if (composing.value || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void submit()
  }

  // 取消鈕、右上角 X、Esc 與點遮罩都走這裡
  function cancel() {
    if (!busy.value) options.close()
  }

  return { ips, errors, reason, cleared, busy, composing, reasonBox, progressBox, ready, edit, submit, onEnter, cancel }
}
</script>

<script setup lang="ts">
import { LinkOutlined } from '@ant-design/icons-vue'
import { Alert, Button, Input, Modal } from 'ant-design-vue'
import { fetchNginxStatus, SMTP_CARD_URL } from '../../shared/mail'
import { sendRequest } from './haApi'

const props = defineProps<{ open: boolean; candidates: HaStatus['candidates']; mailMissing: boolean }>()
const emit = defineEmits<{ close: []; done: [result: HaResult] }>()

/** 帶入的主 IP；網址不是這台的位址時是空字串 */
const filledIn = ref('')
const recipients = ref('')

const { ips, errors, reason, cleared, busy, composing, reasonBox, progressBox, ready, edit, submit, onEnter, cancel } = useHaIps({
  open: () => props.open,
  prefix: 'ha-request',
  initial: () => {
    filledIn.value = props.candidates.find(({ address }) => address === location.hostname)?.address ?? ''
    return { primaryIp: filledIn.value, standbyIp: '', vip: '' }
  },
  send: sendRequest,
  staysWhenRefused: true,
  done: result => emit('done', result),
  close: () => emit('close'),
})

const hints = computed(() => ({
  primaryIp: filledIn.value && ips.value.primaryIp === filledIn.value ? 'remoteStr.haPrimaryIpHint' : '',
  standbyIp: 'remoteStr.haStandbyIpHint',
  vip: 'remoteStr.haHint',
}))

watch(() => props.open && !props.mailMissing, async (wanted, _, onCleanup) => {
  recipients.value = ''
  if (!wanted) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const { mail } = await fetchNginxStatus()
    if (active) recipients.value = mail.trim()
  } catch {
    // 收件人只供參考，讀不到就不顯示，照樣可以送出
  }
}, { immediate: true })
</script>

<template>
  <Modal
    :open="open" :title="t('remoteStr.haEnable')" :width="520" :focus-trigger-after-close="false"
    :ok-text="t('remoteStr.haSubmitWait')" :cancel-text="t('remoteStr.haCancel')" :confirm-loading="busy"
    :ok-button-props="{ disabled: !ready }" :cancel-button-props="{ disabled: busy }" @ok="submit" @cancel="cancel"
  >
    <div class="ha-ips" :aria-busy="busy" @compositionstart="composing = true" @compositionend="composing = false">
      <Alert v-if="mailMissing" id="ha-request-mail" type="warning" show-icon role="status" :message="t('remoteStr.haMail')">
        <template #action>
          <Button type="link" class="ha-ips-link" :href="SMTP_CARD_URL" :disabled="busy">
            <template #icon><LinkOutlined aria-hidden="true" /></template>{{ t('mailStr.goToCard') }}
          </Button>
        </template>
      </Alert>
      <Alert v-else-if="recipients" id="ha-request-mail" type="info" show-icon role="status" :message="t('mailStr.recipientIs', recipients)" />
      <div v-for="key in HA_IP_KEYS" :key="key">
        <label :for="`ha-request-${key}`">{{ t(HA_IP_LABELS[key]) }}</label>
        <Input
          :id="`ha-request-${key}`" :value="ips[key]" :readonly="busy" autocomplete="off"
          :placeholder="key === 'vip' ? t('remoteStr.haPlaceholder') : undefined"
          :status="errors[key] ? 'error' : undefined" :aria-invalid="errors[key] ? 'true' : undefined"
          :aria-describedby="errors[key] || hints[key] ? `ha-request-${key}-note` : undefined"
          @update:value="edit(key, $event)" @keydown.enter="onEnter"
        />
        <p v-if="errors[key] || hints[key]" :id="`ha-request-${key}-note`" :class="{ 'ha-ips-error': errors[key] }">
          {{ errors[key] || t(hints[key]) }}
        </p>
      </div>
      <div v-if="reason" ref="reasonBox" tabindex="-1"><Alert type="error" show-icon role="alert" :message="reason" /></div>
    </div>
    <!-- 常駐：報讀器只唸已存在的 live region 裡的變動；放在 aria-busy 外面，否則可能等到結束才唸 -->
    <div ref="progressBox" class="ha-ips-live" data-region="progress" role="status" tabindex="-1">
      <Alert v-if="busy || cleared" type="info" show-icon role="presentation" :message="t(busy ? 'remoteStr.haChecking' : 'remoteStr.haCleared')" />
    </div>
  </Modal>
</template>

<!-- 兩台的視窗共用，所以不加 scoped -->
<style>
.ha-ips { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; overflow-wrap: anywhere; }
.ha-ips label { display: block; margin-bottom: 6px; }
.ha-ips p { margin: 4px 0 0; color: #6E6C66; }
.ha-ips p.ha-ips-error { color: #A83A3A; }
.ha-ips-link.ant-btn { height: auto; min-height: 22px; padding: 0 4px; }
.ha-ips-live { margin-top: 16px; }
/* 沒有內容時不佔間距；display: none 會讓它離開無障礙樹 */
.ha-ips-live:empty { position: absolute; }
</style>
