<script setup lang="ts">
import { computed, type DirectiveBinding } from 'vue'
import { Table, type CheckboxProps, type TableColumnsType, type TableProps } from 'ant-design-vue'
import { t } from '../i18n'
import { paginationOf } from '../list/pagination'
import type { usePagedList } from '../list/usePagedList'

const props = withDefaults(defineProps<{
  columns: TableColumnsType
  list: ReturnType<typeof usePagedList>
  selectable?: boolean
  selectionLabels?: { all: string; row: (record: any) => string }
  rowKey?: string
  /** Optional; when omitted the table renders without a scroll setting. */
  scroll?: TableProps['scroll']
}>(), { rowKey: 'id' })
const selected = defineModel<string[]>('selected', { default: () => [] })

const pagination = computed(() => {
  const { curr, limit, count, goto } = props.list
  return paginationOf({ curr: curr.value, limit: limit.value, count: count.value }, goto)
})
const rowSelection = computed(() => props.selectable ? {
  selectedRowKeys: selected.value,
  onChange: (keys: (string | number)[]) => { selected.value = keys.map(String) },
  ...(props.selectionLabels && {
    getCheckboxProps: (record: unknown): CheckboxProps & { 'aria-label': string } => ({
      'aria-label': props.selectionLabels!.row(record),
    }),
  }),
} : undefined)

// Ant Table 的 getCheckboxProps 只套用到資料列，表頭沿用內建全選行為並補上譯名。
function vSelectAllLabel(root: HTMLElement, { value }: DirectiveBinding<string | undefined>) {
  if (value) root.querySelector('thead .ant-table-selection-column input[type=checkbox]')?.setAttribute('aria-label', value)
}
</script>

<template>
  <Table
    v-select-all-label="selectable ? selectionLabels?.all : undefined"
    :columns="columns"
    :data-source="list.records.value"
    :loading="list.loading.value"
    :pagination="pagination"
    :row-key="rowKey"
    :row-selection="rowSelection"
    :scroll="scroll"
  >
    <template #emptyText>{{ t('commonStr.noData') }}</template>
    <template v-if="$slots.bodyCell" #bodyCell="cell"><slot name="bodyCell" v-bind="cell" /></template>
  </Table>
</template>
