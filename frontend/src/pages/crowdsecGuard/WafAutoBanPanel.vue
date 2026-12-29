<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Alert, Button, InputNumber, Modal, Spin, Switch, message } from 'ant-design-vue'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { fetchAutoBan, saveAutoBan } from './api'
import { createLatest } from './view'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [open: boolean] }>()

type FieldKey = 'windowMinutes' | 'threshold' | 'hours'

// 不設 min：InputNumber 失焦時會把低於 min 的值改成 min，輸入 0 會被悄悄存成 1
const FIELDS: { key: FieldKey; id: string; label: string; max: number }[] = [
  { key: 'windowMinutes', id: 'waf-auto-ban-window', label: 'crowdsecGuardStr.wafAutoBanWindow', max: 1440 },
  { key: 'threshold', id: 'waf-auto-ban-threshold', label: 'crowdsecGuardStr.wafAutoBanThreshold', max: 100000 },
  { key: 'hours', id: 'waf-auto-ban-hours', label: 'crowdsecGuardStr.wafAutoBanDuration', max: 8760 },
]

const enabled = ref(false)
const form = reactive<Record<FieldKey, number | undefined>>({ windowMinutes: undefined, threshold: undefined, hours: undefined })
const saved = ref(true)
const available = ref(true)
const loaded = ref(false)
const loadFailed = ref(false)
const saving = ref(false)
const saveFailed = ref(false)

// 清空欄位時 InputNumber 給的是 null
const isValid = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1
const allValid = computed(() => FIELDS.every((f) => isValid(form[f.key])))
const showError = (key: FieldKey) => available.value && !isValid(form[key])

// 關掉再開時，只採用最後一次讀取的結果
const latest = createLatest()

async function load() {
  loaded.value = false
  loadFailed.value = false
  saveFailed.value = false
  await latest(fetchAutoBan, (o) => {
    if (!o.ok) {
      // 登入過期時頁面會跳轉，維持載入中
      loadFailed.value = !(o.error instanceof SessionExpiredError)
      return
    }
    enabled.value = o.value.enabled
    form.windowMinutes = o.value.windowMinutes
    form.threshold = o.value.threshold
    form.hours = o.value.hours
    saved.value = o.value.saved
    available.value = o.value.available
    loaded.value = true
  })
}

watch(() => props.open, (open) => {
  if (open) void load()
}, { immediate: true })

function close() {
  if (!saving.value) emit('update:open', false)
}

async function save() {
  const { windowMinutes, threshold, hours } = form
  if (saving.value || !isValid(windowMinutes) || !isValid(threshold) || !isValid(hours)) return
  saving.value = true
  saveFailed.value = false
  try {
    await saveAutoBan({ enabled: enabled.value, windowMinutes, threshold, hours })
    message.success(t('crowdsecGuardStr.wafAutoBanSaved'))
    emit('update:open', false)
  } catch (err) {
    saveFailed.value = !(err instanceof SessionExpiredError)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Modal :open="open" :title="t('crowdsecGuardStr.wafAutoBanSettings')" :width="600" @cancel="close">
    <Alert v-if="loadFailed" type="error" show-icon :message="t('crowdsecGuardStr.wafAutoBanLoadError')">
      <template #action>
        <Button size="small" class="waf-auto-ban-retry" @click="load">{{ t('commonStr.wafRetry') }}</Button>
      </template>
    </Alert>
    <div v-else-if="!loaded" class="auto-ban-busy" aria-busy="true">
      <Spin size="small" />
      <span role="status">{{ t('crowdsecGuardStr.wafAutoBanLoading') }}</span>
    </div>
    <div v-else class="auto-ban-body" :aria-busy="saving">
      <Alert v-if="!available" type="warning" show-icon :message="t('crowdsecGuardStr.wafAutoBanUnavailable')" />
      <div class="auto-ban-enable">
        <Switch v-model:checked="enabled" :disabled="!available || saving" aria-labelledby="waf-auto-ban-enable-label" />
        <span id="waf-auto-ban-enable-label">{{ t('crowdsecGuardStr.wafAutoBanEnable') }}</span>
      </div>
      <div class="auto-ban-fields">
        <div v-for="f in FIELDS" :key="f.key">
          <label :for="f.id">{{ t(f.label) }}</label>
          <InputNumber
            :id="f.id"
            v-model:value="form[f.key]"
            class="auto-ban-input"
            :max="f.max"
            :precision="0"
            :disabled="!available || saving"
            :status="showError(f.key) ? 'error' : ''"
            :aria-invalid="showError(f.key)"
            :aria-describedby="showError(f.key) ? `${f.id}-error` : undefined"
          />
          <p v-if="showError(f.key)" :id="`${f.id}-error`" class="auto-ban-field-error" role="alert">{{ t('crowdsecGuardStr.wafPositiveInteger') }}</p>
        </div>
      </div>
      <p v-if="!enabled" class="auto-ban-quiet">{{ t('crowdsecGuardStr.wafAutoBanOff') }}</p>
      <p v-else-if="allValid" class="auto-ban-quiet">
        {{ t('crowdsecGuardStr.wafAutoBanOnRule', form.hours!, form.threshold!, form.windowMinutes!) }}
      </p>
      <Alert type="info" show-icon :message="t('crowdsecGuardStr.wafAutoBanAllowlist')" />
      <p v-if="!saved" class="auto-ban-quiet">{{ t('crowdsecGuardStr.wafAutoBanDefaults') }}</p>
      <Alert v-if="saveFailed" type="error" show-icon :message="t('crowdsecGuardStr.wafAutoBanSaveError')" />
      <div v-if="saving" class="auto-ban-busy">
        <Spin size="small" />
        <span role="status">{{ t('crowdsecGuardStr.wafSaving') }}</span>
      </div>
    </div>
    <template #footer>
      <Button :disabled="saving" @click="close">{{ t('crowdsecGuardStr.wafCancel') }}</Button>
      <!-- 欄位無效時仍可按：按下不送出，錯誤留在欄位旁 -->
      <Button type="primary" class="waf-auto-ban-save" :disabled="!loaded || !available || saving" @click="save">
        {{ t('crowdsecGuardStr.wafSettingsSave') }}
      </Button>
    </template>
  </Modal>
</template>

<style scoped>
.auto-ban-body {
  display: grid;
  gap: 12px;
}
.auto-ban-enable,
.auto-ban-busy {
  display: flex;
  align-items: center;
  gap: 8px;
}
.auto-ban-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}
.auto-ban-fields label {
  display: block;
  margin-bottom: 4px;
}
.auto-ban-input {
  width: 100%;
}
.auto-ban-field-error {
  margin: 4px 0 0;
  color: #cf1322;
  font-size: 12px;
}
.auto-ban-quiet {
  margin: 0;
  color: #666;
}
</style>
