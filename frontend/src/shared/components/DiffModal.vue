<script setup lang="ts">
import { ref, useId, watchPostEffect } from 'vue'
import { Button, Modal } from 'ant-design-vue'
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
  title: string
  before: string
  after: string
  baseTextName: string
  newTextName: string
  sideBySide?: boolean
}>()
defineEmits<{ close: [] }>()
const output = ref<HTMLDivElement>()
const titleId = useId()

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
  <Modal :open="open" wrap-class-name="diff-modal" :width="1560" :style="{ maxWidth: 'calc(100vw - 24px)' }" centered @cancel="$emit('close')">
    <template #title><span :id="titleId">{{ title }}</span></template>
    <div ref="output" class="diff-output" role="region" tabindex="0" :aria-labelledby="titleId"></div>
    <template #footer><Button @click="$emit('close')">{{ t('commonStr.close') }}</Button></template>
  </Modal>
</template>

<style scoped>
/* Modal 的外框由 ant-design-vue 產生，拿不到 scoped 屬性，用 wrap class 限定範圍。 */
:global(.diff-modal .ant-modal-content) {
  display: flex;
  flex-direction: column;
  max-height: min(820px, calc(100vh - 24px));
}
:global(.diff-modal .ant-modal-body) {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}
.diff-output {
  flex: 1;
  min-width: 0;
  overflow: auto;
}
.diff-output :deep(table.diff) {
  box-sizing: border-box;
  width: max-content;
  min-width: max(100%, 1000px);
  font-size: 12px;
  line-height: 20px;
  white-space: pre;
}
.diff-output :deep(table.diff tbody td) {
  padding: 0 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.diff-output :deep(table.diff tbody tr th) {
  box-sizing: border-box;
  padding: 0 4px;
}
/* 42px 是下限：儲存格放不下行號時，表格會自己把欄位撐寬。 */
.diff-output :deep(table.diff.inlinediff tbody tr th) {
  width: 42px;
}
/* 並排：兩個 1fr 一樣寬，而且不小於兩欄中最長的一行；長行不會壓到另一欄。 */
.diff-output :deep(table.diff:not(.inlinediff)) {
  display: grid;
  grid-template-columns: minmax(42px, max-content) 1fr minmax(42px, max-content) 1fr;
}
.diff-output :deep(table.diff:not(.inlinediff) :is(thead, tbody, tr)) {
  display: contents;
}
/* thead 改成 display: contents 後不再畫底色與框線，改由儲存格畫。 */
.diff-output :deep(table.diff:not(.inlinediff) thead th) {
  border-bottom: 1px solid #E3DFD5;
  background: #F0EEE6;
}
/* grid 不會合併框線，只留不會重疊的邊，免得變成 2px。 */
.diff-output :deep(table.diff:not(.inlinediff) tbody tr th) {
  border-width: 0 1px 1px;
}
.diff-output :deep(table.diff:not(.inlinediff) tbody tr th:first-child) {
  border-left-width: 0;
}
.diff-output :deep(table.diff:not(.inlinediff) tbody th.author) {
  grid-column: 1 / -1;
  border-width: 1px 0 0;
}
</style>
