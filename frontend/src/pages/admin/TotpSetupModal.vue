<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Alert, Button, Form, FormItem, Input, Spin, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { enableTotp, setupTotp } from './api'

const props = defineProps<{ id: string }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const state = ref<'loading' | 'failed' | 'ready'>('loading')
/** 取金鑰被拒時的後端訊息；空字串就顯示通用文字 */
const refusal = ref('')
const secret = ref<{ setupId: string; key: string; qr: string }>()
const code = ref('')
const error = ref('')
const cleared = ref(false)
const submitting = ref(false)
const composing = ref(false)
const box = ref<HTMLElement>()
/** 每開一個設定批次或關窗就遞增；回應回來時不同，代表已經過期 */
let session = 0

const liveText = computed(() => {
  if (state.value === 'loading') return t('adminStr.totpLoading')
  return cleared.value ? t('commonStr.errorCleared') : ''
})

const focusBox = () => nextTick(() => box.value?.focus())
const focusCode = () => nextTick(() => document.getElementById('totp-code')?.focus())

function fail(text = '') {
  refusal.value = text
  secret.value = undefined
  state.value = 'failed'
  void focusBox()
}

async function load() {
  const current = ++session
  state.value = 'loading'
  refusal.value = ''
  secret.value = undefined
  code.value = ''
  error.value = ''
  cleared.value = false
  void focusBox()
  try {
    const result = await setupTotp(props.id)
    if (current !== session) return
    secret.value = result
    state.value = 'ready'
    void focusCode()
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (current !== session || e instanceof SessionExpiredError) return
    // 只有 ApiError 的訊息來自後端；瀏覽器的連線錯誤不顯示原文
    fail(e instanceof ApiError && e.message.trim() ? e.message : '')
  }
}

function edit(value: string) {
  code.value = value
  if (!error.value) return
  error.value = ''
  cleared.value = true
}

function reject(text: string) {
  error.value = text
  void focusCode()
}

async function submit() {
  if (submitting.value || !secret.value) return
  cleared.value = false
  error.value = ''
  if (!/^\d{6}$/.test(code.value)) return reject(t('adminStr.totpCodeIncomplete'))
  const current = session
  submitting.value = true
  try {
    const result = await enableTotp(props.id, secret.value.setupId, code.value)
    if (current !== session) return
    if (result.ok) {
      message.success(t('adminStr.totpEnabled'))
      emit('saved')
    } else if (result.expired) {
      fail()
    } else {
      reject(result.msg || t('commonStr.requestFailed'))
    }
  } catch (e) {
    if (current === session) notifyError(e)
  } finally {
    submitting.value = false
  }
}

function onEnter(event: KeyboardEvent) {
  // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
  if (composing.value || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void submit()
}

onMounted(load)
onBeforeUnmount(() => { session++ })
</script>

<template>
  <FormModal
    open
    :title="t('adminStr.totpSetup')"
    :submitting="submitting"
    :width="450"
    :ok-button-props="{ disabled: state !== 'ready' }"
    :cancel-button-props="{ disabled: submitting }"
    :live-text="liveText"
    :wrap-props="{ 'aria-describedby': state === 'ready' ? 'setup-help' : undefined }"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <div
      ref="box"
      tabindex="-1"
      :aria-busy="submitting || state === 'loading'"
      @compositionstart="composing = true"
      @compositionend="composing = false"
    >
      <div v-if="state === 'loading'" class="totp-loading"><Spin /> {{ t('adminStr.totpLoading') }}</div>
      <Alert v-else-if="state === 'failed'" type="error" show-icon :message="refusal || t('adminStr.totpLoadFailed')">
        <template #action><Button size="small" @click="load">{{ t('commonStr.retry') }}</Button></template>
      </Alert>
      <template v-else-if="secret">
        <p id="setup-help">{{ t('adminStr.totpSetupHelp') }}</p>
        <img id="totp-qr" class="totp-qr" :src="secret.qr" :alt="t('adminStr.qr')" width="200" height="200">
        <p>{{ t('adminStr.privateKey') }}: <span id="totp-secret" class="totp-secret">{{ secret.key }}</span></p>
        <Alert class="totp-pending" type="info" show-icon role="status" :message="t('adminStr.totpPending')" />
        <Form layout="vertical">
          <FormItem :label="t('loginStr.authCode')" html-for="totp-code" :validate-status="error ? 'error' : undefined">
            <Input
              id="totp-code"
              :value="code"
              type="text"
              inputmode="numeric"
              :maxlength="6"
              autocomplete="one-time-code"
              :readonly="submitting"
              :aria-invalid="error ? 'true' : undefined"
              :aria-describedby="error ? 'totp-code-error' : undefined"
              @update:value="edit"
              @keydown.enter="onEnter"
            />
            <template v-if="error" #help><span id="totp-code-error">{{ error }}</span></template>
          </FormItem>
        </Form>
      </template>
    </div>
  </FormModal>
</template>

<style scoped>
.totp-loading { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 32px 0; }
.totp-qr { display: block; max-width: 100%; height: auto; margin: 0 auto 12px; }
.totp-secret { overflow-wrap: anywhere; }
.totp-pending { margin-bottom: 16px; }
</style>
