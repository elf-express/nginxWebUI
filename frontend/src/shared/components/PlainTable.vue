<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { Table, type TableColumnsType } from 'ant-design-vue'
import { t } from '../i18n'

// 不分頁列表（舊頁一次列出全部的 www、template、stream）
const props = withDefaults(defineProps<{
  columns: TableColumnsType
  records: unknown[]
  loading?: boolean
  selectable?: boolean
  tree?: boolean
  expandAll?: boolean
  rowKey?: string
}>(), { rowKey: 'id', loading: false })
const selected = defineModel<string[]>('selected', { default: () => [] })

type RowKey = string | number
const expanded = ref<RowKey[]>([])

function expandableKeys(rows: unknown[]): RowKey[] {
  const keys: RowKey[] = []
  for (const row of rows as Record<string, unknown>[]) {
    if (Array.isArray(row.children) && row.children.length) {
      keys.push(row[props.rowKey] as RowKey, ...expandableKeys(row.children))
    }
  }
  return keys
}

watchEffect(() => {
  expanded.value = props.tree && props.expandAll ? expandableKeys(props.records) : []
})

const expansion = computed(() => props.tree && props.expandAll ? {
  expandedRowKeys: expanded.value,
  onExpandedRowsChange: (keys: RowKey[]) => { expanded.value = keys },
} : {})

const rowSelection = computed(() => props.selectable ? {
  selectedRowKeys: selected.value,
  onChange: (keys: (string | number)[]) => { selected.value = keys.map(String) },
} : undefined)
</script>

<template>
  <Table
    v-bind="expansion"
    :columns="columns"
    :data-source="records"
    :loading="loading"
    :pagination="false"
    :row-key="rowKey"
    :row-selection="rowSelection"
  >
    <template #emptyText>{{ t('commonStr.noData') }}</template>
    <template v-if="$slots.bodyCell" #bodyCell="cell"><slot name="bodyCell" v-bind="cell" /></template>
  </Table>
</template>
