<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Modal, Textarea } from 'ant-design-vue'
import FilePickButton from '../../../shared/components/FilePickButton.vue'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { splitText } from '../ipTags'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ import: [values: string[]]; close: [] }>()

const text = ref('')
const file = ref<File | null>(null)
// 只採用最後一次提交的讀檔結果；關窗或重開後，還沒讀完的一律作廢
let request = 0

watch(() => props.open, (open) => {
  request += 1
  if (!open) return
  text.value = ''
  file.value = null
})

// 同舊頁：有選檔案時只用檔案，忽略文字框
async function submit(): Promise<void> {
  const current = ++request
  let content = text.value
  if (file.value) {
    try {
      content = await file.value.text()
    } catch (err) {
      if (current === request) notifyError(err)
      return
    }
    if (current !== request) return
  }
  const values = splitText(content)
  if (values.length) emit('import', values)
  emit('close')
}
</script>

<template>
  <Modal :open="open" :title="t('denyAllowStr.batchImport')" :width="600" @cancel="emit('close')">
    <Textarea
      id="ip-batch-text"
      v-model:value="text"
      :rows="9"
      :placeholder="t('denyAllowStr.batchPlaceholder')"
      :aria-label="t('denyAllowStr.batchImport')"
    />
    <div class="ip-batch-file">
      <FilePickButton :label="t('commonStr.selectFile')" accept=".txt,.csv" @picked="file = $event" />
      <span v-if="file">{{ file.name }}</span>
      <span class="ip-batch-note">{{ `${t('denyAllowStr.importFile')} (.txt / .csv)` }}</span>
    </div>
    <template #footer>
      <Button type="primary" data-action="ip-batch-submit" @click="submit">{{ t('commonStr.submit') }}</Button>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.ip-batch-file { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
.ip-batch-note { color: #52514E; font-size: 12px; }
</style>
