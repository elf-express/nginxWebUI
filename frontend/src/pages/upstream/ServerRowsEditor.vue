<script setup lang="ts">
import { computed } from 'vue'
import { Button, Input, InputNumber, Select, Switch, Table, type TableColumnsType } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import type { ServerForm } from './servers'

const rows = defineModel<ServerForm[]>({ required: true })

const columns = computed<TableColumnsType>(() => [
  { title: t('serverStr.status'), key: 'enable', width: 70 },
  { title: 'ip', key: 'server', width: 150 },
  { title: t('upstreamStr.port'), key: 'port', width: 90 },
  { title: t('upstreamStr.weight'), key: 'weight', width: 90 },
  { title: t('upstreamStr.maxFail'), key: 'maxFails', width: 90 },
  { title: t('upstreamStr.maxConns'), key: 'maxConns', width: 90 },
  { title: t('upstreamStr.failWait'), key: 'failTimeout', width: 90 },
  { title: t('upstreamStr.status'), key: 'status', width: 110 },
  { title: t('upstreamStr.otherParm'), key: 'param' },
  { title: t('commonStr.operation'), key: 'operation', width: 80 },
])
const statusOptions = computed(() => [
  { value: 'none', label: t('upstreamStr.none') },
  { value: 'down', label: t('upstreamStr.down') },
  { value: 'backup', label: t('upstreamStr.backup') },
])
const numberKeys = ['weight', 'maxFails', 'maxConns', 'failTimeout'] as const

function update(index: number, patch: Partial<ServerForm>) {
  rows.value = rows.value.map((row, i) => i === index ? { ...row, ...patch } : row)
}

function remove(index: number) {
  rows.value = rows.value.filter((_, i) => i !== index)
}
</script>

<template>
  <Table class="server-rows" :columns="columns" :data-source="rows" :pagination="false" row-key="key" size="small">
    <template #emptyText>{{ t('commonStr.noData') }}</template>
    <template #headerCell="{ column }">
      <template v-if="column.key === 'server' || column.key === 'port'">
        {{ column.title }} <span class="required">*</span>
      </template>
    </template>
    <template #bodyCell="{ column, record, index }">
      <Switch
        v-if="column.key === 'enable'"
        :checked="record.enable"
        :aria-label="t('serverStr.status')"
        @update:checked="(value: unknown) => update(index, { enable: value === true })"
      />
      <Input
        v-else-if="column.key === 'server'"
        :value="record.server"
        :aria-label="'ip'"
        @update:value="(value: string) => update(index, { server: value })"
      />
      <InputNumber
        v-else-if="column.key === 'port'"
        class="number-input"
        :min="1"
        :max="65535"
        :precision="0"
        :value="record.port !== '' && Number.isFinite(Number(record.port)) ? Number(record.port) : undefined"
        :aria-label="t('upstreamStr.port')"
        @update:value="(value: string | number | null) => update(index, { port: value == null ? '' : String(value) })"
      />
      <InputNumber
        v-else-if="numberKeys.includes(column.key as typeof numberKeys[number])"
        class="number-input"
        :value="record[column.key as string] === '' ? undefined : Number(record[column.key as string])"
        :aria-label="String(column.title)"
        @update:value="(value: string | number | null) => update(index, { [column.key as string]: value == null ? '' : String(value) })"
      />
      <Select
        v-else-if="column.key === 'status'"
        :value="record.status"
        :options="statusOptions"
        :aria-label="t('upstreamStr.status')"
        class="status-select"
        @update:value="(value: unknown) => update(index, { status: value as ServerForm['status'] })"
      />
      <Input
        v-else-if="column.key === 'param'"
        :value="record.param"
        :aria-label="t('upstreamStr.otherParm')"
        @update:value="(value: string) => update(index, { param: value })"
      />
      <Button v-else-if="column.key === 'operation'" size="small" danger @click="remove(index)">{{ t('commonStr.del') }}</Button>
    </template>
  </Table>
</template>

<style scoped>
.required { color: #ff4d4f; }
.number-input, .status-select { width: 100%; }
</style>
