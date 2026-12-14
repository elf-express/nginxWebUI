<script setup lang="ts">
import { computed } from 'vue'
import { Table, type TableColumnsType } from 'ant-design-vue'
import { t } from '../i18n'

// 不分頁列表（舊頁一次列出全部的 www、template、stream）
const props = withDefaults(defineProps<{
  columns: TableColumnsType
  records: unknown[]
  loading?: boolean
  selectable?: boolean
  rowKey?: string
}>(), { rowKey: 'id', loading: false })
const selected = defineModel<string[]>('selected', { default: () => [] })

const rowSelection = computed(() => props.selectable ? {
  selectedRowKeys: selected.value,
  onChange: (keys: (string | number)[]) => { selected.value = keys.map(String) },
} : undefined)
</script>

<template>
  <Table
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
