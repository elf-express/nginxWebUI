<script setup lang="ts">
import { ref } from 'vue'
import { Form, FormItem, Input, InputPassword, Select } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { changePass, type AdminDetail } from './api'

const props = defineProps<{ admin: AdminDetail }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const pass = ref('')
const auth = ref(String(props.admin.auth))
const submitting = ref(false)
const authOptions = [
  { value: 'false', label: t('commonStr.no') },
  { value: 'true', label: t('commonStr.yes') },
]

async function submit() {
  if (submitting.value) return
  submitting.value = true
  try {
    await changePass(props.admin.id, pass.value, auth.value === 'true')
    emit('saved')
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
    :title="t('commonStr.editPass')"
    :submitting="submitting"
    :width="450"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Form layout="vertical" :disabled="submitting">
      <FormItem :label="t('adminStr.name')" html-for="admin-pass-name">
        <Input id="admin-pass-name" :value="admin.name" readonly />
      </FormItem>
      <FormItem :label="t('adminStr.pass')" html-for="admin-pass">
        <InputPassword
          id="admin-pass"
          v-model:value="pass"
          autocomplete="new-password"
          :placeholder="t('adminStr.passHint')"
        />
      </FormItem>
      <FormItem :label="t('adminStr.twoStep')" html-for="admin-pass-auth">
        <Select id="admin-pass-auth" v-model:value="auth" :options="authOptions" :virtual="false" />
      </FormItem>
    </Form>
  </FormModal>
</template>
