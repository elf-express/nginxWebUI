<script setup lang="ts">
import { ref, watchPostEffect } from 'vue'
import { Modal } from 'ant-design-vue'
import { t } from '../i18n'

declare const difflib: {
  stringAsLines(text: string): string[]
  SequenceMatcher: new (base: string[], next: string[]) => { get_opcodes(): unknown[] }
}
declare const diffview: {
  buildView(options: {
    baseTextLines: string[]
    newTextLines: string[]
    opcodes: unknown[]
    baseTextName: string
    newTextName: string
    viewType: 0 | 1
  }): HTMLTableElement
}

const props = defineProps<{
  open: boolean
  before: string
  after: string
  baseTextName: string
  newTextName: string
  sideBySide?: boolean
}>()
defineEmits<{ close: [] }>()
const output = ref<HTMLDivElement>()

watchPostEffect(() => {
  if (!props.open || !output.value) return
  if (typeof difflib === 'undefined' || typeof diffview === 'undefined') {
    output.value.textContent = t('commonStr.errorInfo')
    return
  }
  const base = difflib.stringAsLines(props.before)
  const next = difflib.stringAsLines(props.after)
  output.value.replaceChildren(diffview.buildView({
    baseTextLines: base,
    newTextLines: next,
    opcodes: new difflib.SequenceMatcher(base, next).get_opcodes(),
    baseTextName: props.baseTextName,
    newTextName: props.newTextName,
    viewType: props.sideBySide ? 0 : 1,
  }))
})
</script>

<template>
  <Modal :open="open" :width="1000" centered :footer="null" @cancel="$emit('close')">
    <div ref="output" class="diff-output"></div>
  </Modal>
</template>

<style scoped>
.diff-output {
  margin-top: 24px;
  max-height: calc(90vh - 72px);
  overflow: auto;
}
.diff-output :deep(table.diff) {
  width: 100%;
}
</style>
