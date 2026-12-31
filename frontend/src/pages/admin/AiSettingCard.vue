<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Button, Card, Checkbox, ConfigProvider, Input, InputPassword, message, Modal } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { fetchAi, saveAi, testAi, type AiSettingForm } from './api'

const form = ref<AiSettingForm>({ baseUrl: '', model: '', apiKey: '', timeoutSeconds: '', clearApiKey: false })
const hasApiKey = ref(false)
const loaded = ref(false)
const saving = ref(false)
const testing = ref(false)
const fieldsDisabled = computed(() => !loaded.value || saving.value)

function showError(error: unknown) {
  if (error instanceof SessionExpiredError) return
  const content = error instanceof ApiError ? error.message : ''
  Modal.error({ content: content || t('commonStr.errorInfo'), okText: t('commonStr.close') })
}

async function load() {
  loaded.value = false
  try {
    const { baseUrl, model, timeoutSeconds, hasApiKey: keySet } = await fetchAi()
    form.value = { baseUrl, model, apiKey: '', timeoutSeconds: String(timeoutSeconds), clearApiKey: false }
    hasApiKey.value = keySet
    loaded.value = true
  } catch (error) {
    showError(error)
  }
}

async function save() {
  saving.value = true
  try {
    await saveAi(form.value)
    message.success(t('aiStr.saved'))
    await load()
  } catch (error) {
    showError(error)
  } finally {
    saving.value = false
  }
}

async function testConnection() {
  testing.value = true
  try {
    const reply = await testAi()
    Modal.info({ content: t('aiStr.testOk', reply), okText: t('commonStr.close') })
  } catch (error) {
    showError(error)
  } finally {
    testing.value = false
  }
}

onMounted(load)
</script>

<template>
  <Card id="aiSettingBox" :title="t('aiStr.settingTitle')" size="small">
    <p class="setting-tip">{{ t('aiStr.settingTip') }}</p>
    <div class="ai-fields">
      <label for="aiBaseUrl">{{ t('aiStr.baseUrl') }}</label>
      <Input id="aiBaseUrl" v-model:value="form.baseUrl" :disabled="fieldsDisabled" placeholder="http://ollama:11434/v1" autocomplete="off" />
      <label for="aiModel">{{ t('aiStr.model') }}</label>
      <Input id="aiModel" v-model:value="form.model" :disabled="fieldsDisabled" placeholder="qwen2.5-coder:7b" autocomplete="off" />
      <label for="aiApiKey">{{ t('aiStr.apiKey') }}</label>
      <InputPassword
        id="aiApiKey"
        v-model:value="form.apiKey"
        :disabled="fieldsDisabled"
        :visibility-toggle="false"
        autocomplete="new-password"
        aria-describedby="aiApiKeyState"
      />
      <small id="aiApiKeyState" class="key-state">{{ loaded ? t(hasApiKey ? 'aiStr.apiKeySet' : 'aiStr.apiKeyUnset') : '' }}</small>
      <Checkbox id="aiClearKey" v-model:checked="form.clearApiKey" :disabled="fieldsDisabled">{{ t('aiStr.clearKey') }}</Checkbox>
      <label for="aiTimeout">{{ t('aiStr.timeout') }}</label>
      <Input id="aiTimeout" v-model:value="form.timeoutSeconds" :disabled="fieldsDisabled" type="number" :min="10" :max="600" />
    </div>
    <ConfigProvider :auto-insert-space-in-button="false">
      <div class="card-actions">
        <Button type="primary" :disabled="!loaded || testing" :loading="saving" @click="save">{{ t('aiStr.save') }}</Button>
        <Button :disabled="!loaded || saving" :loading="testing" @click="testConnection">{{ t('aiStr.test') }}</Button>
      </div>
    </ConfigProvider>
  </Card>
</template>

<style scoped>
.setting-tip { margin: 0 0 12px; color: #52514E; font-size: 12px; line-height: 1.6; }
.ai-fields { display: grid; gap: 4px; }
.ai-fields label:not(:first-child) { margin-top: 4px; }
.key-state { color: #52514E; }
.card-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
</style>
