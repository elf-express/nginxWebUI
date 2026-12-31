<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Modal } from 'ant-design-vue'
import { post } from '../http'
import { t } from '../i18n'
import { notifyError } from '../notify'
import CodePane from './CodePane.vue'

const props = defineProps<{ open: boolean; text?: string; type?: string; id?: string; subtitle?: string }>()
const emit = defineEmits<{ close: [] }>()
const preview = ref('')

watch([() => props.open, () => props.text], async ([open, text], _, onCleanup) => {
  if (!open) return
  preview.value = text ?? ''
  if (text !== undefined) return
  const type = props.type ?? ''
  let active = true
  onCleanup(() => { active = false })
  try {
    const conf = await post<string>('/adminPage/main/preview', props.id ? { id: props.id, type } : { type })
    if (active) preview.value = conf ?? ''
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })
</script>

<template>
  <Modal
    :open="open" :title="t('commonStr.preview')" :width="960" centered wrap-class-name="preview-modal"
    @cancel="emit('close')"
  >
    <div v-if="subtitle" class="preview-subtitle">{{ subtitle }}</div>
    <CodePane :text="preview" :ariaLabel="t('commonStr.preview')" />
    <template #footer>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<!-- 對話框掛在 body 底下，scoped 選不到，改用 wrap-class-name 限定範圍 -->
<style>
.ant-modal-wrap.preview-modal .ant-modal { max-width: calc(100vw - 24px); }
.preview-modal .ant-modal-content {
  display: flex; flex-direction: column; box-sizing: border-box;
  height: 760px; max-height: calc(100vh - 24px);
}
.preview-modal .ant-modal-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
/* 標題列下方有 8px，往上收到離標題 2px */
.preview-modal .preview-subtitle {
  flex: none; margin: -6px 0 10px; color: #52514E; font-size: 12px; line-height: 20px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>
