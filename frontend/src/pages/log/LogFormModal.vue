<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Button, Input, message } from 'ant-design-vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import FormModal from '../../shared/components/FormModal.vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveLog } from './api'
import { validateLog, type LogForm } from './form'

const props = defineProps<{ initial: LogForm }>()
const emit = defineEmits<{ saved: [path: string]; cancel: [] }>()
const form = reactive({ ...props.initial })
const picking = ref(false)
const submitting = ref(false)

async function submit() {
  const key = validateLog(form)
  if (key) {
    message.warning(t(key))
    return
  }
  submitting.value = true
  try {
    await saveLog(form)
    emit('saved', form.path)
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
    :title="t(form.id ? 'commonStr.edit' : 'logStr.add')"
    :submitting="submitting"
    @submit="submit"
    @cancel="!submitting && emit('cancel')"
  >
    <label for="log-path">{{ t('logStr.path') }}</label>
    <div style="display: flex; gap: 8px">
      <Input id="log-path" v-model:value="form.path" :disabled="submitting" />
      <Button :aria-label="t('commonStr.selectFile')" :disabled="submitting" @click="picking = true">
        <template #icon><FolderOpenOutlined /></template>
      </Button>
    </div>
  </FormModal>
  <ServerFilePicker :open="picking" @select="form.path = $event" @close="picking = false" />
</template>
