<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Modal, Textarea } from 'ant-design-vue'
import { post } from '../http'
import { t } from '../i18n'
import { notifyError } from '../notify'

const props = defineProps<{ open: boolean; type: string; id?: string }>()
const emit = defineEmits<{ close: [] }>()
const text = ref('')

watch(() => props.open, async (open, _, onCleanup) => {
  if (!open) return
  text.value = ''
  let active = true
  onCleanup(() => { active = false })
  try {
    const conf = await post<string>('/adminPage/main/preview', props.id ? { id: props.id, type: props.type } : { type: props.type })
    if (active) text.value = conf ?? ''
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })
</script>

<template>
  <Modal :open="open" :title="t('commonStr.preview')" :width="800" @cancel="emit('close')">
    <Textarea :value="text" readonly class="preview-text" :aria-label="t('commonStr.preview')" />
    <template #footer>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.preview-text {
  height: 500px;
  resize: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: pre;
}
</style>
