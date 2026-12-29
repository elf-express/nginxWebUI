<script setup lang="ts">
import { computed, ref, watch } from 'vue'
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

async function load() {
  state.value = 'loading'
  await latest(fetchWafWebhook, (o) => {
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
</script>

<template>
  <Modal v-model:open="open" :title="t('crowdsecGuardStr.wafWebhookSettings')">
    <div v-if="state === 'loading'" class="waf-webhook-loading" aria-busy="true">
      <Spin size="small" />
      <span role="status">{{ t('crowdsecGuardStr.wafWebhookLoading') }}</span>
    </div>
    <Alert v-else-if="state === 'error'" type="error" show-icon class="waf-webhook-load-error" :message="t('crowdsecGuardStr.wafWebhookLoadError')">
      <template #action>
        <Button size="small" class="waf-webhook-retry" @click="load">{{ t('commonStr.wafRetry') }}</Button>
      </template>
    </Alert>
    <template v-else>
      <Alert v-if="state === 'unavailable'" type="warning" show-icon class="waf-webhook-unavailable" :message="t('crowdsecGuardStr.wafWebhookUnavailable')" />
      <Form layout="vertical">
        <div class="waf-webhook-switch">
          <Switch id="waf-webhook-enabled" v-model:checked="form.enabled" :disabled="locked" />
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
    <template #footer>
      <Button class="waf-webhook-cancel" @click="open = false">{{ t('crowdsecGuardStr.wafCancel') }}</Button>
      <Button type="primary" class="waf-webhook-save" disabled>{{ t('crowdsecGuardStr.wafSettingsSave') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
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
