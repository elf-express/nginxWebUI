<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Form, FormItem, Input, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { disableTotp } from './api'

const props = defineProps<{ id: string }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const code = ref('')
const error = ref('')
const cleared = ref(false)
const submitting = ref(false)
let unmounted = false

const focusCode = () => nextTick(() => document.getElementById('totp-off-code')?.focus())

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
  if (submitting.value) return
  cleared.value = false
  error.value = ''
  if (!/^\d{6}$/.test(code.value)) return reject(t('adminStr.totpCodeIncomplete'))
  submitting.value = true
  try {
    const result = await disableTotp(props.id, code.value)
    if (unmounted) return
    if (result.ok) {
      message.success(t('adminStr.totpDisabled'))
      emit('saved')
    } else {
      reject(result.msg || t('commonStr.requestFailed'))
    }
  } catch (e) {
    if (!unmounted) notifyError(e)
  } finally {
    submitting.value = false
  }
}

function onEnter(event: KeyboardEvent) {
  // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void submit()
}

onMounted(focusCode)
onBeforeUnmount(() => { unmounted = true })
</script>

<template>
  <FormModal
    open
    :title="t('adminStr.totpDisable')"
    :submitting="submitting"
    :width="450"
    :cancel-text="t('commonStr.cancel')"
    :cancel-button-props="{ disabled: submitting }"
    :wrap-props="{ 'aria-describedby': 'off-help' }"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Form layout="vertical" :aria-busy="submitting">
      <p id="off-help">{{ t('adminStr.totpDisableHelp') }}</p>
      <FormItem :label="t('loginStr.authCode')" html-for="totp-off-code" :validate-status="error ? 'error' : undefined">
        <Input
          id="totp-off-code"
          :value="code"
          type="text"
          inputmode="numeric"
          :maxlength="6"
          autocomplete="one-time-code"
          :readonly="submitting"
          :aria-invalid="error ? 'true' : undefined"
          :aria-describedby="error ? 'totp-off-code-error' : undefined"
          @update:value="edit"
          @keydown.enter="onEnter"
        />
        <template v-if="error" #help><span id="totp-off-code-error">{{ error }}</span></template>
      </FormItem>
    </Form>
    <!-- 常駐：報讀器只唸已存在的 live region 裡的變動 -->
    <p class="visually-hidden" role="status">{{ cleared ? t('commonStr.errorCleared') : '' }}</p>
  </FormModal>
</template>

<style scoped>
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
</style>
