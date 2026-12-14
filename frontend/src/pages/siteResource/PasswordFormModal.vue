<script lang="ts">
export interface PasswordForm {
  id: string
  name: string
  pass: string
  descr: string
}
</script>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Input, InputPassword, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { savePassword } from './api'

const props = defineProps<{ initial: PasswordForm }>()
const emit = defineEmits<{ saved: []; cancel: [] }>()
const form = reactive({ ...props.initial })
const submitting = ref(false)

async function submit() {
  if (submitting.value) return
  if (!form.name || !form.pass) {
    message.warning(t('passwordStr.notFill'))
    return
  }
  submitting.value = true
  try {
    await savePassword(form)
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
    :title="t(form.id ? 'commonStr.edit' : 'commonStr.add')"
    :width="400"
    :submitting="submitting"
    @submit="submit"
    @cancel="!submitting && emit('cancel')"
  >
    <div class="field">
      <label for="password-name">{{ t('passwordStr.name') }}</label>
      <Input id="password-name" v-model:value="form.name" :disabled="submitting" />
    </div>
    <div class="field">
      <label for="password-pass">{{ t('passwordStr.pass') }}</label>
      <InputPassword id="password-pass" v-model:value="form.pass" autocomplete="new-password" :visibility-toggle="false" :disabled="submitting" />
    </div>
    <div class="field">
      <label for="password-descr">{{ t('passwordStr.descr') }}</label>
      <Input id="password-descr" v-model:value="form.descr" :disabled="submitting" />
    </div>
  </FormModal>
</template>

<style scoped>
.field { margin-bottom: 12px; }
.field > label { display: block; margin-bottom: 4px; }
</style>
