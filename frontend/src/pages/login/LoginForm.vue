<script setup lang="ts">
import { nextTick, reactive, ref, watch } from 'vue'
import { Alert, Button, Checkbox, Form, FormItem, Input } from 'ant-design-vue'
import { EyeInvisibleOutlined, EyeOutlined, LockOutlined, SafetyOutlined, UserOutlined } from '@ant-design/icons-vue'
import { ApiError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { captchaUrl, getAuth, submitLogin } from './api'
import { clearRemember, messageTarget, saveRemember } from './form'
import type { Credentials } from './types'

defineProps<{ ssoConfigured: boolean }>()

const form = reactive<Credentials>({ name: '', pass: '', code: '' })
const errors = reactive<Credentials>({ name: '', pass: '', code: '' })
const alert = ref('')
const remember = ref(false)
const showPass = ref(false)
const secondStep = ref(false)
const authCode = ref('')
const captcha = ref(captchaUrl())
const busy = ref(false)
const composing = ref(false)
const codeInput = ref<{ focus: () => void } | null>(null)
const authCodeInput = ref<{ focus: () => void } | null>(null)

// 補上欄位就清除該欄的前端檢查錯誤；errors.code 是後端回的，留到下次送出才清
watch(() => form.name, () => { errors.name = '' })
watch(() => form.pass, () => { errors.pass = '' })

function refreshCaptcha() {
  captcha.value = captchaUrl()
}

async function fail(err: unknown) {
  const msg = err instanceof ApiError ? err.message : ''
  if (messageTarget(msg, t('loginStr.backError1')) === 'captcha') errors.code = msg
  else alert.value = msg || t('commonStr.errorInfo')
  // 伺服器在失敗時已銷毀驗證碼，要換圖重填
  secondStep.value = false
  form.code = ''
  refreshCaptcha()
  await nextTick()
  codeInput.value?.focus()
}

async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  alert.value = errors.name = errors.pass = errors.code = ''
  try {
    await action()
  } catch (err) {
    await fail(err)
  } finally {
    busy.value = false
  }
}

async function signIn(code: string) {
  const { autoKey } = await submitLogin({ ...form }, code, remember.value)
  if (remember.value && autoKey) saveRemember(localStorage, autoKey, Date.now())
  else clearRemember(localStorage)
  window.location.href = '/adminPage/monitor'
}

const submitCredentials = () => run(async () => {
  if (form.name === '') errors.name = t('loginStr.error1')
  if (form.pass === '') errors.pass = t('loginStr.error2')
  if (errors.name || errors.pass) return
  const { auth } = await getAuth({ ...form })
  if (!auth) return signIn('')
  authCode.value = ''
  secondStep.value = true
  await nextTick()
  authCodeInput.value?.focus()
})

const submitAuthCode = () => run(() => signIn(authCode.value))

function onEnter(event: KeyboardEvent, submit: () => Promise<void>) {
  // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
  if (composing.value || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void submit()
}
</script>

<template>
  <div @compositionstart="composing = true" @compositionend="composing = false">
    <div v-if="secondStep" class="login-step">{{ t('loginStr.step2') }} · {{ t('loginStr.googleAuth') }}</div>
    <h1 class="login-title">{{ t('loginStr.title1') }}</h1>
    <Alert v-if="alert" class="login-alert" type="error" show-icon :message="alert" />
    <Form layout="vertical">
      <!-- 第二步時只隱藏：欄位的值與驗證碼圖都要留著，重新要圖會讓填好的驗證碼失效 -->
      <div v-show="!secondStep">
        <FormItem :label="t('loginStr.name')" html-for="name" :validate-status="errors.name ? 'error' : undefined" :help="errors.name || undefined">
          <Input id="name" v-model:value="form.name" size="large" autocomplete="username" :aria-invalid="errors.name ? 'true' : undefined"
            @keydown.enter="onEnter($event, submitCredentials)">
            <template #prefix><UserOutlined class="login-icon" aria-hidden="true" /></template>
          </Input>
        </FormItem>
        <FormItem :label="t('loginStr.pass')" html-for="pass" :validate-status="errors.pass ? 'error' : undefined" :help="errors.pass || undefined">
          <Input id="pass" v-model:value="form.pass" size="large" :type="showPass ? 'text' : 'password'" autocomplete="current-password"
            :aria-invalid="errors.pass ? 'true' : undefined" @keydown.enter="onEnter($event, submitCredentials)">
            <template #prefix><LockOutlined class="login-icon" aria-hidden="true" /></template>
            <template #suffix>
              <button id="passToggle" type="button" class="login-toggle" :aria-label="t('loginStr.showPass')" :aria-pressed="showPass" @click="showPass = !showPass">
                <EyeOutlined v-if="showPass" aria-hidden="true" /><EyeInvisibleOutlined v-else aria-hidden="true" />
              </button>
            </template>
          </Input>
        </FormItem>
        <FormItem :label="t('loginStr.code')" html-for="code" :validate-status="errors.code ? 'error' : undefined" :help="errors.code || undefined">
          <div class="login-captcha">
            <Input id="code" ref="codeInput" v-model:value="form.code" size="large" autocomplete="off" :aria-invalid="errors.code ? 'true' : undefined"
              @keydown.enter="onEnter($event, submitCredentials)">
              <template #prefix><SafetyOutlined class="login-icon" aria-hidden="true" /></template>
            </Input>
            <button type="button" class="login-captcha-refresh" :aria-label="t('commonStr.refreshCaptcha')" @click="refreshCaptcha">
              <img id="codeImg" :src="captcha" alt="" />
            </button>
          </div>
        </FormItem>
        <div class="login-remember"><Checkbox id="remember" v-model:checked="remember">{{ t('loginStr.remember') }}</Checkbox></div>
        <Button type="primary" size="large" block :loading="busy" :disabled="busy" @click="submitCredentials">{{ t('loginStr.login') }}</Button>
        <Button v-if="ssoConfigured" class="login-second-button" size="large" block href="/adminPage/sso/redirect">{{ t('loginStr.ssoLogin') }}</Button>
      </div>
      <div v-if="secondStep">
        <FormItem :label="t('loginStr.authCode')" html-for="codeInput">
          <Input id="codeInput" ref="authCodeInput" v-model:value="authCode" size="large" type="text" inputmode="numeric" autocomplete="one-time-code"
            :maxlength="6" @keydown.enter="onEnter($event, submitAuthCode)">
            <template #prefix><SafetyOutlined class="login-icon" aria-hidden="true" /></template>
          </Input>
        </FormItem>
        <Button type="primary" size="large" block :loading="busy" :disabled="busy" @click="submitAuthCode">{{ t('commonStr.submit') }}</Button>
        <Button class="login-second-button" size="large" block @click="secondStep = false">{{ t('commonStr.close') }}</Button>
      </div>
    </Form>
  </div>
</template>

<style scoped>
.login-step {
  position: absolute; top: -13px; left: 36px; max-width: calc(100% - 72px); box-sizing: border-box; padding: 4px 12px;
  background: #e6f4ff; border-radius: 12px; color: #0958d9; font-size: 12px;
}
.login-title { margin: 0 0 26px; font-size: 20px; font-weight: 600; line-height: 1.3; }
.login-alert { margin-bottom: 18px; }
.login-icon { color: rgba(0, 0, 0, .25); }
.login-toggle { padding: 0 4px; border: 0; background: transparent; color: rgba(0, 0, 0, .45); cursor: pointer; }
.login-captcha { display: flex; gap: 10px; }
.login-captcha-refresh { flex: none; width: 112px; height: 40px; padding: 0; overflow: hidden; border: 1px solid #d9d9d9; border-radius: 6px; background: #fff; cursor: pointer; }
.login-captcha-refresh img { display: block; width: 100%; height: 100%; object-fit: contain; }
.login-toggle:focus-visible, .login-captcha-refresh:focus-visible { outline: 2px solid #1e9fff; outline-offset: 2px; }
.login-remember { margin-bottom: 22px; }
.login-second-button { margin-top: 12px; }
</style>
