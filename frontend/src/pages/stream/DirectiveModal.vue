<script setup lang="ts">
import { ref, watch } from 'vue'
import { Input, Textarea, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveDirective, type StreamRow } from './api'

// 單行指令（舊模式）的新增與編輯；row 有值為編輯
const props = defineProps<{ open: boolean; row?: StreamRow }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const name = ref('')
const value = ref('')
const submitting = ref(false)

// 每次開啟都依 row 重設
watch(() => [props.open, props.row] as const, ([open]) => {
  if (!open) return
  name.value = props.row?.name ?? ''
  value.value = props.row?.value ?? ''
  submitting.value = false
}, { immediate: true })

async function submit() {
  if (submitting.value) return
  if (!name.value.trim()) {
    message.warning(t('stream.noname'))
    return
  }
  submitting.value = true
  try {
    await saveDirective({ id: props.row?.id ?? '', name: name.value, value: value.value })
    emit('saved')
  } catch (error) {
    // 編輯區塊列時後端回 blockEditorStr.legacyOverwriteBlocked
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <FormModal
    :open="open"
    :title="t(row ? 'stream.edit' : 'stream.add')"
    :width="600"
    :submitting="submitting"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <div class="directive-form">
      <label for="name">{{ t('commonStr.name') }}</label>
      <Input id="name" v-model:value="name" :disabled="submitting" autocomplete="off" />
      <label for="value">{{ t('commonStr.value') }}</label>
      <Textarea id="value" v-model:value="value" :disabled="submitting" :rows="6" />
    </div>
  </FormModal>
</template>

<style scoped>
.directive-form {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 16px;
}
.directive-form > label { line-height: 32px; text-align: right; }
</style>
