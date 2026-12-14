<script setup lang="ts">
import { ref } from 'vue'
import { Form, FormItem, Input, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { testAuth } from './api'

const props = defineProps<{ secret: string }>()
const emit = defineEmits<{ close: [] }>()

const code = ref('')
const submitting = ref(false)

async function submit() {
  if (submitting.value) return
  submitting.value = true
  try {
    const authenticated = await testAuth(props.secret, code.value)
    if (authenticated) {
      message.success(t('adminStr.testSuccess'))
    } else {
      message.warning(t('adminStr.testFail'))
    }
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <FormModal
    open
    :title="t('loginStr.googleAuth')"
    :submitting="submitting"
    :width="400"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Form layout="vertical" :disabled="submitting">
      <FormItem :label="t('loginStr.authCode')" html-for="admin-totp-code">
        <Input id="admin-totp-code" v-model:value="code" type="number" />
      </FormItem>
    </Form>
  </FormModal>
</template>
