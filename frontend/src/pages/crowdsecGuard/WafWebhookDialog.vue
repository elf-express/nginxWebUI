<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Form, FormItem, Input, Modal, Spin, Switch, Typography } from 'ant-design-vue'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { fetchWafWebhook, saveWafWebhook, testWafWebhook, type WafWebhookSettings } from './api'
import { createLatest } from './view'
import {
  MAX_THRESHOLD,
  MAX_WINDOW,
  formatMinute,
  numberState,
  reasonKey,
  testParams,
  urlState,
  type WafWebhookForm,
} from './wafWebhook'

const open = defineModel<boolean>('open', { required: true })

const state = ref<'loading' | 'error' | 'unavailable' | 'ready'>('loading')
const settings = ref<WafWebhookSettings | null>(null)
const form = ref<WafWebhookForm>(toForm(null))
// 已存的值：表單跟它不同才需要儲存
const baseline = ref<WafWebhookForm>(toForm(null))
const locked = computed(() => state.value !== 'ready')

// 移出過的欄位才顯示提醒，免得一邊輸入一邊報錯
const touched = ref(allTouched(false))
const checks = computed(() => {
  const { enabled, url, windowMinutes, threshold } = form.value
  return {
    url: urlState(url, enabled),
    window: numberState(windowMinutes, enabled, MAX_WINDOW),
    threshold: numberState(threshold, enabled, MAX_THRESHOLD),
  }
})
const hints = computed(() => ({
  url: touched.value.url ? urlHint(checks.value.url) : '',
  window: touched.value.window ? numberHint(checks.value.window, MAX_WINDOW) : '',
  threshold: touched.value.threshold ? numberHint(checks.value.threshold, MAX_THRESHOLD) : '',
}))

const result = ref<{ kind: 'saving' | 'saved' | 'testing' | 'ok' | 'error'; text: string } | null>(null)
const saving = computed(() => result.value?.kind === 'saving')
const canSave = computed(
  () =>
    !locked.value && !saving.value && Object.values(checks.value).every((c) => c === 'ok') && !sameForm(form.value, baseline.value),
)
const canTest = computed(
  () => !locked.value && !saving.value && result.value?.kind !== 'testing' && !!form.value.url.trim() && checks.value.url === 'ok',
)

type Focusable = { focus: () => void }
const panel = ref<HTMLElement | null>(null)
const retryButton = ref<Focusable | null>(null)
const enableSwitch = ref<Focusable | null>(null)
const testButton = ref<Focusable | null>(null)
const saveButton = ref<Focusable | null>(null)
const cancelButton = ref<Focusable | null>(null)

const summary = computed(() => {
  const { enabled, windowMinutes, threshold } = form.value
  if (!enabled) {
    return t('crowdsecGuardStr.wafWebhookOff')
  }
  if (numberState(windowMinutes, true, MAX_WINDOW) !== 'ok' || numberState(threshold, true, MAX_THRESHOLD) !== 'ok') {
    return ''
  }
  return t('crowdsecGuardStr.wafWebhookRule', Number(threshold), Number(windowMinutes))
})

const lastFailure = computed(() => {
  const s = settings.value
  if (!s?.lastFailureAt) {
    return ''
  }
  return t('crowdsecGuardStr.wafWebhookFailureAt', formatMinute(s.lastFailureAt), reasonText(s.lastFailure, s.httpStatus))
})

function toForm(s: WafWebhookSettings | null): WafWebhookForm {
  return {
    enabled: s?.enabled ?? false,
    url: s?.url ?? '',
    windowMinutes: String(s?.windowMinutes ?? ''),
    threshold: String(s?.threshold ?? ''),
  }
}

function trimmed(f: WafWebhookForm): WafWebhookForm {
  return { enabled: f.enabled, url: f.url.trim(), windowMinutes: f.windowMinutes.trim(), threshold: f.threshold.trim() }
}

function sameForm(a: WafWebhookForm, b: WafWebhookForm): boolean {
  return JSON.stringify(trimmed(a)) === JSON.stringify(trimmed(b))
}

function allTouched(value: boolean) {
  return { url: value, window: value, threshold: value }
}

function urlHint(check: ReturnType<typeof urlState>): string {
  if (check === 'ok') {
    return ''
  }
  return t(check === 'required' ? 'crowdsecGuardStr.wafWebhookUrlRequired' : 'crowdsecGuardStr.wafWebhookUrlInvalid')
}

function numberHint(check: ReturnType<typeof numberState>, max: number): string {
  if (check === 'ok') {
    return ''
  }
  return check === 'positive' ? t('crowdsecGuardStr.wafPositiveInteger') : t('crowdsecGuardStr.wafWebhookRange', 1, max)
}

function reasonText(reason?: string | null, httpStatus?: number | null): string {
  const key = reasonKey(reason)
  return httpStatus == null ? t(key) : t(key, httpStatus)
}

function onToggle(enabled: unknown) {
  if (enabled) {
    touched.value = allTouched(true)
  }
}

// 載入、儲存與測試共用：關掉再開或連按重試時，只採用最後一次請求的結果
const latest = createLatest()

/** 回傳結果是否被採用：關掉再開之後才回來的舊結果不算 */
async function load(): Promise<boolean> {
  state.value = 'loading'
  result.value = null
  touched.value = allTouched(false)
  return latest(fetchWafWebhook, (o) => {
    if (o.ok) {
      settings.value = o.value
      form.value = toForm(o.value)
      baseline.value = toForm(o.value)
      state.value = o.value ? 'ready' : 'unavailable'
    } else if (!(o.error instanceof SessionExpiredError)) {
      state.value = 'error'
    }
  })
}

async function save() {
  if (!canSave.value) {
    return
  }
  const sent = trimmed(form.value)
  holdFocus()
  result.value = { kind: 'saving', text: t('crowdsecGuardStr.wafSaving') }
  const applied = await latest(
    async () => {
      await saveWafWebhook(sent)
      // 已經存好了，重讀失敗不算儲存失敗，改以送出的值為準
      return fetchWafWebhook().catch(() => undefined)
    },
    (o) => {
      if (!o.ok) {
        result.value = o.error instanceof SessionExpiredError ? null : { kind: 'error', text: t('crowdsecGuardStr.wafWebhookSaveError') }
        return
      }
      result.value = { kind: 'saved', text: t('crowdsecGuardStr.wafWebhookSaved') }
      baseline.value = o.value ? toForm(o.value) : sent
      // 等待期間又改過的內容留著，不用重讀的值蓋掉
      if (sameForm(form.value, sent)) {
        form.value = { ...baseline.value }
      }
      if (o.value !== undefined) {
        settings.value = o.value
        state.value = o.value ? 'ready' : 'unavailable'
      }
    },
  )
  if (applied) {
    // 存好後表單沒有改動，「儲存」仍停用，改到「取消」
    await settleFocus(() => (canSave.value ? saveButton.value : cancelButton.value))
  }
}

async function sendTest() {
  if (!canTest.value) {
    return
  }
  holdFocus()
  result.value = { kind: 'testing', text: t('crowdsecGuardStr.wafWebhookTesting') }
  const applied = await latest(
    () => testWafWebhook(testParams(form.value)),
    (o) => {
      if (o.ok && o.value.ok) {
        result.value = { kind: 'ok', text: t('crowdsecGuardStr.wafWebhookTestOk') }
      } else if (!o.ok && o.error instanceof SessionExpiredError) {
        result.value = null
      } else {
        const reason = o.ok ? reasonText(o.value.reason, o.value.httpStatus) : reasonText()
        result.value = { kind: 'error', text: t('crowdsecGuardStr.wafWebhookTestError', reason) }
      }
    },
  )
  if (applied) {
    await settleFocus(() => testButton.value)
  }
}

watch(open, (value) => {
  if (value) {
    void load()
  }
}, { immediate: true })

/** 按下的按鈕會消失或停用時，先呼叫這個：焦點掉到頁面上，對話框就收不到 Esc，所以等待時放在內容區 */
function holdFocus() {
  panel.value?.focus({ preventScroll: true })
}

/** 有結果後把焦點移到可用的控制項；對話框已關閉，或使用者已移到別的控制項就不動 */
async function settleFocus(target: () => Focusable | null) {
  await nextTick()
  const active = document.activeElement
  if (open.value && (active === panel.value || active === document.body)) {
    target()?.focus()
  }
}

async function retry() {
  holdFocus()
  if (!(await load())) {
    return
  }
  await settleFocus(() => {
    if (state.value === 'error') {
      return retryButton.value
    }
    // 無法設定時開關與欄位都停用，只剩取消
    return state.value === 'unavailable' ? cancelButton.value : enableSwitch.value
  })
}
</script>

<template>
  <Modal v-model:open="open" :title="t('crowdsecGuardStr.wafWebhookSettings')">
    <div ref="panel" class="waf-webhook-panel" tabindex="-1">
      <div v-if="state === 'loading'" class="waf-webhook-loading" aria-busy="true">
        <Spin size="small" />
        <span role="status">{{ t('crowdsecGuardStr.wafWebhookLoading') }}</span>
      </div>
      <Alert v-else-if="state === 'error'" type="error" show-icon class="waf-webhook-load-error" :message="t('crowdsecGuardStr.wafWebhookLoadError')">
        <template #action>
          <Button ref="retryButton" size="small" class="waf-webhook-retry" @click="retry">{{ t('commonStr.wafRetry') }}</Button>
        </template>
      </Alert>
      <template v-else>
        <Alert v-if="state === 'unavailable'" type="warning" show-icon class="waf-webhook-unavailable" :message="t('crowdsecGuardStr.wafWebhookUnavailable')" />
        <Form layout="vertical">
          <div class="waf-webhook-switch">
            <Switch id="waf-webhook-enabled" ref="enableSwitch" v-model:checked="form.enabled" :disabled="locked" @change="onToggle" />
            <label for="waf-webhook-enabled">{{ t('crowdsecGuardStr.wafWebhookEnable') }}</label>
          </div>
          <FormItem :label="t('crowdsecGuardStr.wafWebhookUrl')" html-for="waf-webhook-url">
            <Input
              id="waf-webhook-url"
              v-model:value="form.url"
              type="url"
              autocomplete="off"
              :disabled="locked"
              :status="hints.url ? 'error' : ''"
              :aria-invalid="!!hints.url"
              :aria-describedby="hints.url ? 'waf-webhook-url-hint' : undefined"
              @blur="touched.url = true"
            />
            <div class="waf-webhook-hint-slot" :data-hint-a="urlHint('required')" :data-hint-b="urlHint('invalid')">
              <p v-if="hints.url" id="waf-webhook-url-hint" class="waf-webhook-hint waf-webhook-url-hint" role="alert">{{ hints.url }}</p>
            </div>
          </FormItem>
          <div class="waf-webhook-numbers">
            <FormItem :label="t('crowdsecGuardStr.wafWebhookWindow')" html-for="waf-webhook-window">
              <Input
                id="waf-webhook-window"
                v-model:value="form.windowMinutes"
                inputmode="numeric"
                autocomplete="off"
                :disabled="locked"
                :status="hints.window ? 'error' : ''"
                :aria-invalid="!!hints.window"
                :aria-describedby="hints.window ? 'waf-webhook-window-hint' : undefined"
                @blur="touched.window = true"
              />
              <div class="waf-webhook-hint-slot" :data-hint-a="numberHint('positive', MAX_THRESHOLD)" :data-hint-b="numberHint('range', MAX_THRESHOLD)">
                <p v-if="hints.window" id="waf-webhook-window-hint" class="waf-webhook-hint waf-webhook-window-hint" role="alert">{{ hints.window }}</p>
              </div>
            </FormItem>
            <FormItem :label="t('crowdsecGuardStr.wafWebhookThreshold')" html-for="waf-webhook-threshold">
              <Input
                id="waf-webhook-threshold"
                v-model:value="form.threshold"
                inputmode="numeric"
                autocomplete="off"
                :disabled="locked"
                :status="hints.threshold ? 'error' : ''"
                :aria-invalid="!!hints.threshold"
                :aria-describedby="hints.threshold ? 'waf-webhook-threshold-hint' : undefined"
                @blur="touched.threshold = true"
              />
              <div class="waf-webhook-hint-slot" :data-hint-a="numberHint('positive', MAX_THRESHOLD)" :data-hint-b="numberHint('range', MAX_THRESHOLD)">
                <p v-if="hints.threshold" id="waf-webhook-threshold-hint" class="waf-webhook-hint waf-webhook-threshold-hint" role="alert">{{ hints.threshold }}</p>
              </div>
            </FormItem>
          </div>
        </Form>
        <p class="waf-webhook-note">
          <Typography.Text type="secondary">{{ t('crowdsecGuardStr.wafWebhookJson') }}</Typography.Text>
        </p>
        <p v-if="summary" class="waf-webhook-note waf-webhook-summary">
          <Typography.Text type="secondary">{{ summary }}</Typography.Text>
        </p>
        <div class="waf-webhook-actions">
          <Button ref="testButton" class="waf-webhook-test" :disabled="!canTest" @click="sendTest">{{ t('crowdsecGuardStr.wafWebhookTest') }}</Button>
          <div v-if="result" class="waf-webhook-result">
            <Alert v-if="result.kind === 'ok' || result.kind === 'error'" :type="result.kind === 'ok' ? 'success' : 'error'" show-icon :message="result.text" />
            <template v-else>
              <Spin v-if="result.kind !== 'saved'" size="small" />
              <span role="status">{{ result.text }}</span>
            </template>
          </div>
        </div>
        <div class="waf-webhook-failure">
          <strong>{{ t('crowdsecGuardStr.wafWebhookLastFailure') }}</strong>
          <Alert v-if="lastFailure" type="warning" show-icon :message="lastFailure" />
          <p v-else class="waf-webhook-note">
            <Typography.Text type="secondary">{{ t('crowdsecGuardStr.wafWebhookNoFailure') }}</Typography.Text>
          </p>
        </div>
      </template>
    </div>
    <template #footer>
      <Button ref="cancelButton" class="waf-webhook-cancel" @click="open = false">{{ t('crowdsecGuardStr.wafCancel') }}</Button>
      <Button ref="saveButton" type="primary" class="waf-webhook-save" :disabled="!canSave" @click="save">{{ t('crowdsecGuardStr.wafSettingsSave') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
/* 焦點只會由重試、儲存、測試傳送或滑鼠點擊移到這裡：滑鼠造成的不顯示外框，鍵盤操作保留瀏覽器的焦點外框 */
.waf-webhook-panel:focus:not(:focus-visible) {
  outline: none;
}
.waf-webhook-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 52px;
}
.waf-webhook-unavailable,
.waf-webhook-switch {
  margin-bottom: 12px;
}
.waf-webhook-switch {
  display: flex;
  align-items: center;
  gap: 8px;
}
.waf-webhook-numbers {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 8px;
  align-items: end;
}
/*
 * 提醒在欄位失焦時才出現；高度一變，下面的按鈕就會在滑鼠按下與放開之間移走，第一下不算點擊。
 * 所以把可能出現的兩句隱形疊在同一格，先留好目前語言與寬度需要的行數。第一行用欄位原本的下方留白。
 * 兩個數字欄都用上限較長的那句，留的行數相同，輸入框才會對齊。
 */
.waf-webhook-hint-slot {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  margin-bottom: -22px;
  line-height: 22px;
}
.waf-webhook-hint-slot::before,
.waf-webhook-hint-slot::after,
.waf-webhook-hint {
  grid-area: 1 / 1;
}
.waf-webhook-hint-slot::before,
.waf-webhook-hint-slot::after {
  visibility: hidden;
}
.waf-webhook-hint-slot::before {
  content: attr(data-hint-a);
}
.waf-webhook-hint-slot::after {
  content: attr(data-hint-b);
}
.waf-webhook-hint {
  margin: 0;
  color: #b42318;
}
.waf-webhook-actions,
.waf-webhook-result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.waf-webhook-note {
  margin: 0 0 8px;
}
.waf-webhook-failure {
  margin-top: 16px;
}
</style>
