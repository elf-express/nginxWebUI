<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { Alert, Button, Form, FormItem, Input } from 'ant-design-vue'
import { LockOutlined, SafetyOutlined, UserOutlined } from '@ant-design/icons-vue'
import LanguageDialog from '../../shared/components/LanguageDialog.vue'
import { LANG_OPTIONS, flagOf, type LangCode } from '../../shared/components/languageDialog'
import { ApiError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { addAdmin, captchaUrl } from './api'
import { isStrongPassword, messageTarget } from './form'

const props = defineProps<{ lang: LangCode }>()

const form = reactive({ name: '', pass: '', repeat: '', code: '' })
const errors = reactive({ name: '', pass: '', repeat: '', code: '' })
const alert = ref('')
const captcha = ref(captchaUrl())
const busy = ref(false)
const languageOpen = ref(false)
const languageName = LANG_OPTIONS.find((option) => option.code === props.lang)!.label

// 補上欄位就清除該欄的前端檢查錯誤；errors.code 是後端回的，留到下次送出才清
watch(() => form.name, () => { errors.name = '' })
watch(() => form.pass, () => { errors.pass = '' })
watch(() => form.repeat, () => { errors.repeat = '' })

function refreshCaptcha() {
  captcha.value = captchaUrl()
}

/** 順序同舊頁，只標第一個不合的欄位 */
function check(): boolean {
  if (form.name === '') errors.name = t('loginStr.error1')
  else if (form.pass === '') errors.pass = t('loginStr.error2')
  else if (form.repeat === '') errors.repeat = t('loginStr.error2')
  else if (form.pass !== form.repeat) errors.repeat = t('loginStr.error3')
  else if (!isStrongPassword(form.pass)) errors.pass = t('loginStr.tips')
  else return true
  return false
}

async function submit() {
  if (busy.value) return
  alert.value = errors.name = errors.pass = errors.repeat = errors.code = ''
  if (!check()) return
  busy.value = true
  try {
    await addAdmin(form.name, form.pass, form.code)
    window.location.reload()
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : ''
    if (messageTarget(msg, t('loginStr.backError1')) === 'captcha') errors.code = msg
    else alert.value = msg || t('commonStr.errorInfo')
    form.code = ''
    refreshCaptcha()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div>
    <div class="init-head">
      <h1 class="init-title">{{ t('loginStr.title2') }}</h1>
      <Button type="text" @click="languageOpen = true"><img class="init-flag" :src="`/img/${flagOf(lang)}.svg`" alt="" />{{ languageName }}</Button>
    </div>
    <Alert v-if="alert" class="init-alert" type="error" show-icon :message="alert" />
    <Form layout="vertical">
      <FormItem :label="t('loginStr.name')" html-for="adminName" :validate-status="errors.name ? 'error' : undefined" :help="errors.name || undefined">
        <Input id="adminName" v-model:value="form.name" size="large" autocomplete="username" :aria-invalid="errors.name ? 'true' : undefined">
          <template #prefix><UserOutlined class="init-icon" aria-hidden="true" /></template>
        </Input>
      </FormItem>
      <FormItem :label="t('loginStr.pass')" html-for="adminPass" :validate-status="errors.pass ? 'error' : undefined" :help="errors.pass || undefined">
        <Input id="adminPass" v-model:value="form.pass" size="large" type="password" autocomplete="new-password" :aria-invalid="errors.pass ? 'true' : undefined">
          <template #prefix><LockOutlined class="init-icon" aria-hidden="true" /></template>
        </Input>
      </FormItem>
      <FormItem :label="t('loginStr.repeatPass')" html-for="repeatPass" :extra="t('loginStr.tips')" :validate-status="errors.repeat ? 'error' : undefined" :help="errors.repeat || undefined">
        <Input id="repeatPass" v-model:value="form.repeat" size="large" type="password" autocomplete="new-password" :aria-invalid="errors.repeat ? 'true' : undefined">
          <template #prefix><LockOutlined class="init-icon" aria-hidden="true" /></template>
        </Input>
      </FormItem>
      <FormItem :label="t('loginStr.code')" html-for="adminCode" :validate-status="errors.code ? 'error' : undefined" :help="errors.code || undefined">
        <div class="init-captcha">
          <Input id="adminCode" v-model:value="form.code" size="large" autocomplete="off" :aria-invalid="errors.code ? 'true' : undefined">
            <template #prefix><SafetyOutlined class="init-icon" aria-hidden="true" /></template>
          </Input>
          <button type="button" class="init-captcha-refresh" :aria-label="t('commonStr.refreshCaptcha')" @click="refreshCaptcha">
            <img id="adminCodeImg" :src="captcha" alt="" />
          </button>
        </div>
      </FormItem>
      <Button type="primary" size="large" block :loading="busy" :disabled="busy" @click="submit">{{ t('loginStr.add') }}</Button>
    </Form>
    <LanguageDialog v-model:open="languageOpen" :current="lang" :t="t" />
  </div>
</template>

<style scoped>
.init-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 26px; }
.init-title { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.3; }
.init-flag { width: 18px; margin-right: 6px; vertical-align: -2px; }
.init-alert { margin-bottom: 18px; }
.init-icon { color: rgba(0, 0, 0, .25); }
.init-captcha { display: flex; gap: 10px; }
.init-captcha-refresh { flex: none; width: 112px; height: 40px; padding: 0; overflow: hidden; border: 1px solid #d9d9d9; border-radius: 6px; background: #fff; cursor: pointer; }
.init-captcha-refresh:focus-visible { outline: 2px solid #1e9fff; outline-offset: 2px; }
.init-captcha-refresh img { display: block; width: 100%; height: 100%; object-fit: contain; }
</style>
