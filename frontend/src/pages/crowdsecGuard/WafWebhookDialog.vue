<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Form, FormItem, Input, Modal, Spin, Switch, Typography } from 'ant-design-vue'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { fetchWafWebhook, type WafWebhookSettings } from './api'
import { createLatest } from './view'
import { MAX_THRESHOLD, MAX_WINDOW, formatMinute, numberState, reasonKey, type WafWebhookForm } from './wafWebhook'

const open = defineModel<boolean>('open', { required: true })

const state = ref<'loading' | 'error' | 'unavailable' | 'ready'>('loading')
const settings = ref<WafWebhookSettings | null>(null)
const form = ref<WafWebhookForm>(toForm(null))
const locked = computed(() => state.value !== 'ready')

type Focusable = { focus: () => void }
const panel = ref<HTMLElement | null>(null)
const retryButton = ref<Focusable | null>(null)
const enableSwitch = ref<Focusable | null>(null)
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
  const key = reasonKey(s.lastFailure)
  const reason = s.httpStatus == null ? t(key) : t(key, s.httpStatus)
  return t('crowdsecGuardStr.wafWebhookFailureAt', formatMinute(s.lastFailureAt), reason)
})

function toForm(s: WafWebhookSettings | null): WafWebhookForm {
  return {
    enabled: s?.enabled ?? false,
    url: s?.url ?? '',
    windowMinutes: String(s?.windowMinutes ?? ''),
    threshold: String(s?.threshold ?? ''),
  }
}

// 關掉再開或連按重試時，只採用最後一次請求的結果
const latest = createLatest()

/** 回傳結果是否被採用：關掉再開之後才回來的舊結果不算 */
async function load(): Promise<boolean> {
  state.value = 'loading'
  return latest(fetchWafWebhook, (o) => {
    if (o.ok) {
      settings.value = o.value
      form.value = toForm(o.value)
      state.value = o.value ? 'ready' : 'unavailable'
    } else if (!(o.error instanceof SessionExpiredError)) {
      state.value = 'error'
    }
  })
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
            <Switch id="waf-webhook-enabled" ref="enableSwitch" v-model:checked="form.enabled" :disabled="locked" />
            <label for="waf-webhook-enabled">{{ t('crowdsecGuardStr.wafWebhookEnable') }}</label>
          </div>
          <FormItem :label="t('crowdsecGuardStr.wafWebhookUrl')" html-for="waf-webhook-url">
            <Input id="waf-webhook-url" v-model:value="form.url" type="url" autocomplete="off" :disabled="locked" />
          </FormItem>
          <div class="waf-webhook-numbers">
            <FormItem :label="t('crowdsecGuardStr.wafWebhookWindow')" html-for="waf-webhook-window">
              <Input id="waf-webhook-window" v-model:value="form.windowMinutes" inputmode="numeric" autocomplete="off" :disabled="locked" />
            </FormItem>
            <FormItem :label="t('crowdsecGuardStr.wafWebhookThreshold')" html-for="waf-webhook-threshold">
              <Input id="waf-webhook-threshold" v-model:value="form.threshold" inputmode="numeric" autocomplete="off" :disabled="locked" />
            </FormItem>
          </div>
        </Form>
        <p class="waf-webhook-note">
          <Typography.Text type="secondary">{{ t('crowdsecGuardStr.wafWebhookJson') }}</Typography.Text>
        </p>
        <p v-if="summary" class="waf-webhook-note waf-webhook-summary">
          <Typography.Text type="secondary">{{ summary }}</Typography.Text>
        </p>
        <!-- 測試傳送與儲存的行為在 E-946，這裡先停用 -->
        <Button class="waf-webhook-test" disabled>{{ t('crowdsecGuardStr.wafWebhookTest') }}</Button>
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
      <Button type="primary" class="waf-webhook-save" disabled>{{ t('crowdsecGuardStr.wafSettingsSave') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
/* 焦點只會由重試或滑鼠點擊移到這裡：滑鼠造成的不顯示外框，鍵盤操作保留瀏覽器的焦點外框 */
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
.waf-webhook-note {
  margin: 0 0 8px;
}
.waf-webhook-failure {
  margin-top: 16px;
}
</style>
