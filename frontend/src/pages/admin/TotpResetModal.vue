<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Alert, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { disableTotp } from './api'

const props = defineProps<{ id: string; name: string }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const error = ref('')
const submitting = ref(false)
const errorBox = ref<HTMLElement>()
const cancelProps = computed(() => ({ id: 'totp-reset-cancel', disabled: submitting.value }))
let unmounted = false

function fail(text: string) {
  error.value = text || t('commonStr.requestFailed')
  void nextTick(() => errorBox.value?.focus())
}

async function submit() {
  if (submitting.value) return
  error.value = ''
  submitting.value = true
  try {
    const result = await disableTotp(props.id)
    if (unmounted) return
    if (result.ok) {
      message.success(t('adminStr.totpResetDone', props.name))
      emit('saved')
    } else {
      fail(result.msg)
    }
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (!unmounted && !(e instanceof SessionExpiredError)) fail('')
  } finally {
    submitting.value = false
  }
}

onMounted(() => nextTick(() => document.getElementById('totp-reset-cancel')?.focus()))
onBeforeUnmount(() => { unmounted = true })
</script>

<template>
  <FormModal
    open
    :title="t('adminStr.totpDisable')"
    :submitting="submitting"
    :ok-text="t('adminStr.totpDisable')"
    :ok-button-props="{ danger: true }"
    :cancel-text="t('commonStr.cancel')"
    :cancel-button-props="cancelProps"
    :wrap-props="{ 'aria-describedby': 'reset-impact' }"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <div :aria-busy="submitting">
      <div v-if="error" ref="errorBox" class="totp-error" tabindex="-1"><Alert type="error" show-icon :message="error" /></div>
      <p id="reset-impact" class="totp-impact">{{ t('adminStr.totpResetImpact', name) }}</p>
    </div>
  </FormModal>
</template>

<style scoped>
.totp-error { margin-bottom: 12px; }
.totp-impact { overflow-wrap: anywhere; }
</style>
