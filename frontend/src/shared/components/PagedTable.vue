<script setup lang="ts">
import { computed } from 'vue'
import { Table, type TableColumnsType } from 'ant-design-vue'
import { t } from '../i18n'
import { paginationOf } from '../list/pagination'
import type { usePagedList } from '../list/usePagedList'

const props = withDefaults(defineProps<{
  columns: TableColumnsType
  list: ReturnType<typeof usePagedList>
  selectable?: boolean
  rowKey?: string
}>(), { rowKey: 'id' })
const selected = defineModel<string[]>('selected', { default: () => [] })

const pagination = computed(() => {
  const { curr, limit, count, goto } = props.list
  return paginationOf({ curr: curr.value, limit: limit.value, count: count.value }, goto)
})
const rowSelection = computed(() => props.selectable ? {
  selectedRowKeys: selected.value,
  onChange: (keys: (string | number)[]) => { selected.value = keys.map(String) },
} : undefined)
</script>

<template>
  <Table
    :columns="columns"
    :data-source="list.records.value"
    :loading="list.loading.value"
    :pagination="pagination"
    :row-key="rowKey"
    :row-selection="rowSelection"
  >
    <template #emptyText>{{ t('commonStr.noData') }}</template>
    <template v-if="$slots.bodyCell" #bodyCell="cell"><slot name="bodyCell" v-bind="cell" /></template>
  </Table>
</template>
