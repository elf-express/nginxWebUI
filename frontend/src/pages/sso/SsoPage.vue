<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Alert, Button, Input, InputPassword, message } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { callbackUrlOf, fetchSso, saveSso, type SsoSetting } from './api'

const fields = [
  ['codeUrl', 'ssoStr.codeAddr'],
  ['tokenUrl', 'ssoStr.tokenAddr'],
  ['userinfoUrl', 'ssoStr.userinfoAddr'],
  ['jsonpath', 'ssoStr.jsonpath'],
  ['clientID', 'ssoStr.clientId'],
] as const
const callbackUrl = ref(callbackUrlOf(location.origin))
const setting = ref<SsoSetting>()
const clientSecret = ref('')
const loadError = ref(false)
const saving = ref(false)

async function load() {
  loadError.value = false
  try {
    setting.value = await fetchSso()
    if (setting.value.callbackUrl?.trim()) callbackUrl.value = setting.value.callbackUrl
  } catch {
    setting.value = undefined
    loadError.value = true
  }
}

async function submit() {
  if (saving.value || !setting.value) return
  if (!callbackUrl.value.trim()) {
    message.error(t('ssoStr.callbackRequired'))
    return
  }
  saving.value = true
  try {
    await saveSso({ ...setting.value, callbackUrl: callbackUrl.value, clientSecret: clientSecret.value })
    clientSecret.value = ''
    message.success(t('ssoStr.success'))
    await load()
  } catch (err) {
    notifyError(err)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <PageFrame title-key="menuStr.sso" :load-error="loadError" @reload="load">
    <Alert v-if="setting?.needsResave === true" type="warning" show-icon :message="t('ssoStr.needsResave')" />
    <form v-if="setting" class="sso-form" @submit.prevent="submit">
      <template v-for="[key, label] in fields" :key="key">
        <label :for="key">{{ t(label) }}</label>
        <Input
          :id="key"
          v-model:value="setting[key]"
          :disabled="saving"
          :placeholder="key === 'jsonpath' ? t('ssoStr.placeholder') : undefined"
        />
      </template>
      <label for="clientSecret">{{ t('ssoStr.clientSecret') }}</label>
      <div>
        <InputPassword
          id="clientSecret"
          :visibility-toggle="false"
          v-model:value="clientSecret"
          :disabled="saving"
          autocomplete="new-password"
          aria-describedby="secret-status"
        />
        <small id="secret-status">{{ t(setting.clientSecretSet ? 'ssoStr.clientSecretSet' : 'ssoStr.clientSecretUnset') }}</small>
      </div>
      <label for="callbackUrl">{{ t('ssoStr.callbackAddr') }}</label>
      <Input id="callbackUrl" v-model:value="callbackUrl" :disabled="saving" />
      <Button type="primary" :loading="saving" @click="submit">{{ t('commonStr.submit') }}</Button>
    </form>
  </PageFrame>
</template>

<style scoped>
.sso-form {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 16px;
  max-width: 860px;
  margin-top: 32px;
}
label { line-height: 32px; text-align: right; }
small { display: block; margin-top: 4px; }
button { grid-column: 2; justify-self: start; }

@media (max-width: 680px) {
  .sso-form { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  label { text-align: left; }
  button { grid-column: 1; margin-top: 10px; }
}
</style>
