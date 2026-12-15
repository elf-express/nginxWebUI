<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { InputPassword, Input, InputNumber, Select, message } from 'ant-design-vue'
import OkModal from './OkModal.vue'
import { t } from '../i18n'
import { fetchMailSetting, saveMailSetting, validateMail, type MailForm } from '../mail'
import { notifyError } from '../notify'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const visible = ref(false)
const submitting = ref(false)
const passSet = ref(false)
const form = reactive<MailForm>({
  mail_host: '', mail_port: '', mail_from: '', mail_user: '', mail_ssl: 'true', mail_interval: '', mail_pass: '',
})

// 先讀設定：失敗（例如受限帳號沒權限）就只提示並關閉，不顯示對話框
watch(() => props.open, async (open, _, onCleanup) => {
  visible.value = false
  if (!open) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const data = await fetchMailSetting()
    if (!active) return
    form.mail_host = data.mail_host ?? ''
    form.mail_port = data.mail_port ?? ''
    form.mail_from = data.mail_from ?? ''
    form.mail_user = data.mail_user ?? ''
    form.mail_ssl = data.mail_ssl ?? 'true'
    form.mail_interval = data.mail_interval ?? ''
    form.mail_pass = ''
    passSet.value = data.mail_passSet === true
    visible.value = true
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })

async function submit() {
  if (submitting.value) return
  const key = validateMail(form, passSet.value)
  if (key) {
    message.warning(t(key))
    return
  }
  submitting.value = true
  try {
    await saveMailSetting({ ...form })
    emit('saved')
    emit('close')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}

const sslOptions = () => [
  { value: 'true', label: t('commonStr.open') },
  { value: 'false', label: t('commonStr.close') },
]
</script>

<template>
  <OkModal :open="visible" :title="t('remoteStr.setSmtp')" :width="400" :submitting="submitting" @submit="submit" @cancel="!submitting && emit('close')">
    <div class="mail-field">
      <label for="mail_host">{{ t('mailStr.host') }}</label>
      <Input id="mail_host" v-model:value="form.mail_host" />
    </div>
    <div class="mail-field">
      <label for="mail_port">{{ t('mailStr.port') }}</label>
      <Input id="mail_port" v-model:value="form.mail_port" />
    </div>
    <div class="mail-field">
      <label for="mail_from">{{ t('mailStr.from') }}</label>
      <Input id="mail_from" v-model:value="form.mail_from" />
    </div>
    <div class="mail-field">
      <label for="mail_ssl">{{ t('mailStr.ssl') }}</label>
      <Select id="mail_ssl" v-model:value="form.mail_ssl" :options="sslOptions()" />
    </div>
    <div class="mail-field">
      <label for="mail_user">{{ t('mailStr.user') }}</label>
      <Input id="mail_user" v-model:value="form.mail_user" />
    </div>
    <div class="mail-field">
      <label for="mail_pass">{{ t('mailStr.pass') }}</label>
      <InputPassword id="mail_pass" v-model:value="form.mail_pass" autocomplete="new-password" />
      <div class="mail-hint">{{ t(passSet ? 'mailStr.passSet' : 'mailStr.passUnset') }}</div>
    </div>
    <div class="mail-field">
      <label for="mail_interval">{{ t('mailStr.interval') }}</label>
      <InputNumber
        id="mail_interval" class="mail-number" :value="form.mail_interval === '' ? undefined : Number(form.mail_interval)"
        @update:value="(v: string | number | null) => (form.mail_interval = v == null ? '' : String(v))" />
    </div>
  </OkModal>
</template>

<style scoped>
.mail-field { margin-bottom: 12px; }
.mail-field label { display: block; margin-bottom: 4px; }
.mail-hint { color: rgba(0, 0, 0, 0.45); font-size: 12px; margin-top: 2px; }
.mail-number { width: 100%; }
</style>
