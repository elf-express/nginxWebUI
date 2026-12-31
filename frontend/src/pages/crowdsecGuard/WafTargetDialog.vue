<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Form, FormItem, Input, Modal, Select, Spin, Textarea, message } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { applyTargets, previewTargets, type TargetAction, type TargetPreview } from './api'
import { createLatest, targetResultMessage } from './view'

const props = defineProps<{
  open: boolean
  action: TargetAction
  /** 一行一個 IP 或網段 */
  targets: string
  /** 關閉後焦點要回到的按鈕 */
  trigger?: HTMLElement
}>()
const emit = defineEmits<{ 'update:open': [open: boolean]; applied: [] }>()

/** msg 是上一次執行失敗的原因 */
type Item = TargetPreview['items'][number] & { msg?: string }

const DEFAULT_DURATION = '4h'
const actionOptions = [
  { value: 'ban', label: t('crowdsecGuardStr.wafBanIp') },
  { value: 'allow', label: t('crowdsecGuardStr.wafAllowIp') },
]

const step = ref<'input' | 'confirm'>('input')
// 視窗裡可以改處理方式與內容，不回寫 props
const action = ref<TargetAction>('ban')
const lines = ref('')
const duration = ref(DEFAULT_DURATION)
const reason = ref('')
const fieldError = ref('')
/** null 表示還沒有預覽結果；空陣列表示沒有需要變更的項目 */
const items = ref<Item[] | null>(null)
const reviewing = ref(false)
const applying = ref(false)
const failure = ref<{ text: string; detail: string; canRetry: boolean } | null>(null)
const confirmBody = ref<HTMLElement | null>(null)

const confirmText = computed(() => t(action.value === 'ban' ? 'crowdsecGuardStr.wafConfirmBan' : 'crowdsecGuardStr.wafConfirmAllow'))
const title = computed(() => (step.value === 'input' ? t('crowdsecGuardStr.wafPasteTargets') : confirmText.value))
const busyText = computed(() => {
  if (reviewing.value) return t('crowdsecGuardStr.wafReviewLoading')
  return applying.value ? t('crowdsecGuardStr.wafApplyingTargets') : ''
})
// 刻意從清單算，不讀預覽回的 ips、ranges：部分失敗後要依剩下的項目重算
const countsText = computed(() => {
  const list = items.value ?? []
  const ranges = list.filter((i) => i.kind === 'range').length
  return `${t('crowdsecGuardStr.wafAffectedIps', list.length - ranges)} · ${t('crowdsecGuardStr.wafAffectedRanges', ranges)}`
})
const canConfirm = computed(() => !reviewing.value && !applying.value && !!items.value?.length)

watch(() => props.open, (open) => {
  if (!open) return
  step.value = 'input'
  action.value = props.action
  lines.value = props.targets
  duration.value = DEFAULT_DURATION
  reason.value = ''
  fieldError.value = ''
  items.value = null
  reviewing.value = false
  applying.value = false
  failure.value = null
}, { immediate: true })

watch(lines, () => { fieldError.value = '' })

// 按下的按鈕會跟著換步驟消失或停用，焦點掉到頁面上後 Esc 與 Tab 就不在視窗裡，所以主動移進目前步驟
function focusStep() {
  void nextTick(() => {
    const target = step.value === 'input' ? document.getElementById('waf-target-lines') : confirmBody.value
    target?.focus()
  })
}

function backToInput(error = '') {
  reviewing.value = false
  items.value = null
  failure.value = null
  fieldError.value = error
  step.value = 'input'
  focusStep()
}

function fail(err: unknown, key: string, canRetry: boolean) {
  if (err instanceof SessionExpiredError) return
  failure.value = { text: t(key), detail: err instanceof ApiError ? err.message : '', canRetry }
}

const latest = createLatest()

async function review() {
  if (!lines.value.trim()) {
    fieldError.value = t('crowdsecGuardStr.wafTargetEmpty')
    focusStep()
    return
  }
  step.value = 'confirm'
  items.value = null
  failure.value = null
  reviewing.value = true
  focusStep()
  await latest(
    // 送原文，不去頭尾空白：後端回的行號要對得上輸入框
    () => previewTargets(action.value, lines.value),
    (o) => {
      // 等待中回上一步或關閉視窗（含關閉後重開）就不採用
      if (!props.open || !reviewing.value) return
      reviewing.value = false
      if (!o.ok) {
        fail(o.error, 'crowdsecGuardStr.wafReviewError', true)
      } else if (o.value.invalidLine) {
        backToInput(t('crowdsecGuardStr.wafTargetInvalid', o.value.invalidLine))
      } else {
        items.value = o.value.items
      }
    },
  )
}

async function confirm() {
  const list = items.value
  if (applying.value || !list?.length) return
  applying.value = true
  failure.value = null
  focusStep()
  try {
    const result = await applyTargets(action.value, list.map((i) => i.value).join('\n'), duration.value.trim(), reason.value.trim())
    if (result.done.length > 0) emit('applied')
    const outcome = targetResultMessage(result, action.value, t)
    if (outcome.type !== 'error') {
      message[outcome.type](outcome.text, 8)
      // applying 留到下次開啟才清：離場動畫期間按鈕不能恢復，避免再送一次
      emit('update:open', false)
      return
    }
    // 留下所有沒成功的，重試與回上一步都不會再送已成功的
    const finished = new Set(result.done.map((d) => d.value))
    const reasons = new Map(result.failed.map((f) => [f.value, f.msg]))
    items.value = list.filter((i) => !finished.has(i.value)).map((i) => ({ ...i, msg: reasons.get(i.value) }))
    if (finished.size > 0) lines.value = items.value.map((i) => i.value).join('\n')
    failure.value = { text: outcome.text, detail: '', canRetry: false }
  } catch (err) {
    fail(err, 'crowdsecGuardStr.wafApplyError', false)
  }
  applying.value = false
}

// Modal 還的是開啟當下的焦點；有指定觸發按鈕時改還給它（已不在頁面上時 focus 沒有作用，維持 Modal 還的）
function restoreFocus() {
  const trigger = props.trigger
  if (!trigger) return
  trigger.focus({ preventScroll: true })
  // 視窗開著時觸發按鈕可能變成停用而無法聚焦，改放到它所在的可聚焦容器（頁面上是分頁面板）
  if (document.activeElement !== trigger) trigger.closest<HTMLElement>('[tabindex]')?.focus({ preventScroll: true })
}
</script>

<template>
  <Modal
    :open="open"
    :title="title"
    wrap-class-name="waf-target-dialog"
    :closable="!applying"
    :mask-closable="!applying"
    :keyboard="!applying"
    :after-close="restoreFocus"
    @cancel="emit('update:open', false)"
  >
    <Form v-if="step === 'input'" layout="vertical">
      <FormItem :label="t('crowdsecGuardStr.wafPickAction')" html-for="waf-target-action">
        <Select id="waf-target-action" v-model:value="action" class="waf-target-action" :options="actionOptions" />
      </FormItem>
      <FormItem :label="t('crowdsecGuardStr.wafTargetLabel')" html-for="waf-target-lines" :validate-status="fieldError ? 'error' : undefined">
        <Textarea
          id="waf-target-lines"
          v-model:value="lines"
          class="waf-target-lines"
          :rows="3"
          spellcheck="false"
          :aria-invalid="fieldError ? 'true' : undefined"
          :aria-describedby="fieldError ? 'waf-target-help waf-target-error' : 'waf-target-help'"
        />
        <p id="waf-target-help" class="waf-target-note">{{ t('crowdsecGuardStr.wafPasteHelp') }}</p>
        <p v-if="fieldError" id="waf-target-error" class="waf-target-error" role="alert">{{ fieldError }}</p>
      </FormItem>
      <template v-if="action === 'ban'">
        <FormItem :label="t('crowdsecGuardStr.duration')" html-for="waf-target-duration">
          <Input id="waf-target-duration" v-model:value="duration" class="waf-target-duration" />
        </FormItem>
        <FormItem :label="t('crowdsecGuardStr.reason')" html-for="waf-target-reason">
          <Input id="waf-target-reason" v-model:value="reason" class="waf-target-reason" />
        </FormItem>
      </template>
    </Form>

    <div v-else ref="confirmBody" class="waf-target-confirm-body" tabindex="-1" :aria-busy="reviewing || applying">
      <Alert v-if="failure" type="error" show-icon class="waf-target-alert" :message="failure.text" :description="failure.detail || undefined">
        <template v-if="failure.canRetry" #action>
          <Button size="small" class="waf-target-retry" @click="review">{{ t('commonStr.wafRetry') }}</Button>
        </template>
      </Alert>
      <template v-if="items?.length">
        <h3 id="waf-target-heading" class="waf-target-heading">{{ t('crowdsecGuardStr.wafAffected') }}</h3>
        <p class="waf-target-counts">{{ countsText }}</p>
        <!-- 清單會捲動，要能用鍵盤聚焦 -->
        <ul class="waf-target-items" tabindex="0" aria-labelledby="waf-target-heading">
          <li v-for="i in items" :key="i.value" class="waf-target-item">
            <code>{{ i.value }}</code>
            <p v-if="i.kind === 'range'" class="waf-target-note">{{ t('crowdsecGuardStr.wafRangeImpact', i.value) }}</p>
            <p v-if="i.msg" class="waf-target-note">{{ i.msg }}</p>
          </li>
        </ul>
        <Alert v-if="action === 'allow'" type="info" show-icon class="waf-target-impact" :message="t('crowdsecGuardStr.wafAllowImpact')" />
      </template>
      <p v-else-if="items" class="waf-target-none">{{ t('crowdsecGuardStr.wafNoAffected') }}</p>
      <div v-if="busyText" class="waf-target-busy" role="status"><Spin size="small" aria-hidden="true" /> {{ busyText }}</div>
    </div>

    <template #footer>
      <Button class="waf-target-cancel" :disabled="applying" @click="emit('update:open', false)">{{ t('crowdsecGuardStr.wafCancel') }}</Button>
      <Button v-if="step === 'input'" type="primary" class="waf-target-review" :disabled="!!fieldError" @click="review">
        {{ t('crowdsecGuardStr.wafReviewTargets') }}
      </Button>
      <template v-else>
        <Button class="waf-target-back" :disabled="applying" @click="backToInput()">{{ t('crowdsecGuardStr.wafBack') }}</Button>
        <Button type="primary" :danger="action === 'ban'" class="waf-target-confirm" :disabled="!canConfirm" @click="confirm">{{ confirmText }}</Button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.waf-target-note {
  margin: 4px 0 0;
  color: #52514E;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.waf-target-error {
  margin: 4px 0 0;
  color: #C73E3E;
}
.waf-target-heading {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 600;
}
.waf-target-counts,
.waf-target-alert,
.waf-target-impact,
.waf-target-items {
  margin: 0 0 8px;
}
.waf-target-items {
  max-height: 40vh;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.waf-target-item {
  padding: 6px 0;
  overflow-wrap: anywhere;
}
.waf-target-none,
.waf-target-busy {
  margin: 0;
  color: #52514E;
}
</style>
