<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue'
import { Form, FormItem, Input, InputPassword, Typography, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { changePass, type AdminDetail } from './api'
import { checkPasswords } from './form'

const props = defineProps<{ admin: AdminDetail }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const ids = { pass: 'admin-pass', repeat: 'admin-pass-repeat' }
type Field = keyof typeof ids

const form = reactive({ pass: '', repeat: '' })
const error = ref<ReturnType<typeof checkPasswords>>(null)
const cleared = ref(false)
const submitting = ref(false)

const focus = (field: Field) => nextTick(() => document.getElementById(ids[field])?.focus())

function edit(field: Field, value: string) {
  form[field] = value
  if (error.value?.field !== field) return
  error.value = null
  cleared.value = true
}

async function submit() {
  if (submitting.value) return
  cleared.value = false
  error.value = checkPasswords(form.pass, form.repeat)
  if (error.value) return focus(error.value.field)
  submitting.value = true
  try {
    await changePass(props.admin.id, form.pass)
    message.success(t('commonStr.success'))
    emit('saved')
  } catch (e) {
    notifyError(e)
  } finally {
    submitting.value = false
  }
}

onMounted(() => focus('pass'))
</script>

<template>
  <FormModal
    open
    :title="t('commonStr.editPass')"
    :submitting="submitting"
    :width="450"
    :cancel-button-props="{ disabled: submitting }"
    :live-text="cleared ? t('commonStr.errorCleared') : ''"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Form layout="vertical" :aria-busy="submitting">
      <FormItem :label="t('adminStr.name')" html-for="admin-pass-name">
        <Input id="admin-pass-name" :value="admin.name" readonly />
      </FormItem>
      <FormItem
        :label="t('adminStr.passNew')"
        html-for="admin-pass"
        required
        :validate-status="error?.field === 'pass' ? 'error' : undefined"
      >
        <InputPassword
          id="admin-pass"
          :value="form.pass"
          autocomplete="new-password"
          :readonly="submitting"
          :aria-invalid="error?.field === 'pass' ? 'true' : undefined"
          :aria-describedby="error?.field === 'pass' ? 'admin-pass-error' : undefined"
          @update:value="edit('pass', $event)"
        />
        <template v-if="error?.field === 'pass'" #help><span id="admin-pass-error">{{ t(error.key) }}</span></template>
      </FormItem>
      <FormItem
        :label="t('loginStr.repeatPass')"
        html-for="admin-pass-repeat"
        required
        :validate-status="error?.field === 'repeat' ? 'error' : undefined"
      >
        <InputPassword
          id="admin-pass-repeat"
          :value="form.repeat"
          autocomplete="new-password"
          :readonly="submitting"
          :aria-invalid="error?.field === 'repeat' ? 'true' : undefined"
          :aria-describedby="error?.field === 'repeat' ? 'admin-pass-tips admin-pass-repeat-error' : 'admin-pass-tips'"
          @update:value="edit('repeat', $event)"
        />
        <!-- 不用 extra：它會排在錯誤下面，設計稿是提示在上 -->
        <Typography.Text id="admin-pass-tips" type="secondary">{{ t('loginStr.tips') }}</Typography.Text>
        <template v-if="error?.field === 'repeat'" #help><span id="admin-pass-repeat-error">{{ t(error.key) }}</span></template>
      </FormItem>
    </Form>
  </FormModal>
</template>
