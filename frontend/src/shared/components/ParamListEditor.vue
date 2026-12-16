<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Button, Select, Space, Table, Textarea, type TableColumnsType } from 'ant-design-vue'
import BatchInputModal from './BatchInputModal.vue'
import type { BatchItem } from '../batchParams'
import TemplatePicker from './TemplatePicker.vue'
import { t } from '../i18n'
import { notifyError } from '../notify'
import { moveRow, newParamRow, rowsFromTemplateParams, templateRefRow, type ParamRow } from '../params'
import { fetchTemplateParams, type TemplateOption } from '../templates'

const props = withDefaults(defineProps<{
  showPosition?: boolean
  showTemplateButtons?: boolean
  addLabelKey?: string
  templateLabelKey?: string
  templateAsParamLabelKey?: string
  batchInput?: 'append' | 'keep'
}>(), {
  showPosition: false,
  showTemplateButtons: false,
  addLabelKey: 'templateStr.addParam',
  templateLabelKey: 'upstreamStr.selectTemplate',
  templateAsParamLabelKey: 'upstreamStr.selectTemplateAsParam',
})
const emit = defineEmits<{ namesChanged: [names: string[]]; expanding: [busy: boolean] }>()
const rows = defineModel<ParamRow[]>({ required: true })

const autoSize = { minRows: 1, maxRows: 2 }
const batchOpen = ref(false)
const pickerMode = ref<'ref' | 'expand'>()

const columns = computed<TableColumnsType>(() => [
  { title: t('commonStr.name'), key: 'name' },
  { title: t('commonStr.value'), key: 'value' },
  ...(props.showPosition ? [{ title: t('serverStr.paramPosition'), key: 'position', width: 140 }] : []),
  { title: t('commonStr.operation'), key: 'operation', width: 200 },
])
const positionOptions = computed(() => [
  { value: 0, label: t('serverStr.paramAppend') },
  { value: 1, label: t('serverStr.paramPrepend') },
])

function update(index: number, patch: Partial<ParamRow>) {
  rows.value = rows.value.map((row, i) => i === index ? { ...row, ...patch } : row)
}

function remove(index: number) {
  rows.value = rows.value.filter((_, i) => i !== index)
}

function move(index: number, delta: -1 | 1) {
  rows.value = moveRow(rows.value, index, delta)
}

function add() {
  rows.value = [...rows.value, newParamRow()]
}

function appendBatch(items: BatchItem[]) {
  rows.value = [...rows.value, ...items.map(({ name, value }) => ({ ...newParamRow(), name, value }))]
}

let active = true
const expanding = ref(false)

async function onPick(template: TemplateOption) {
  if (pickerMode.value === 'ref') {
    rows.value = [...rows.value, templateRefRow(template)]
    return
  }
  if (expanding.value) return
  expanding.value = true
  emit('expanding', true)
  try {
    const params = await fetchTemplateParams(template.id)
    if (active) rows.value = [...rows.value, ...rowsFromTemplateParams(params)]
  } catch (error) {
    if (active) notifyError(error)
  } finally {
    expanding.value = false
    if (active) emit('expanding', false)
  }
}

// 一般列的名稱（給 template 頁判斷可用層級），名稱變動後 200ms 才送出
const names = computed(() => rows.value.filter(row => !row.templateValue).map(row => row.name))
let timer: ReturnType<typeof setTimeout> | undefined
watch(names, (next, prev) => {
  if (prev && next.length === prev.length && next.every((name, i) => name === prev[i])) return
  clearTimeout(timer)
  timer = setTimeout(() => emit('namesChanged', [...next]), 200)
})
onBeforeUnmount(() => {
  active = false
  clearTimeout(timer)
})
</script>

<template>
  <div class="param-list-editor">
    <Space class="param-toolbar">
      <Button @click="add">{{ t(addLabelKey) }}</Button>
      <template v-if="showTemplateButtons">
        <Button @click="pickerMode = 'ref'">{{ t(templateLabelKey) }}</Button>
        <Button :disabled="expanding" @click="pickerMode = 'expand'">{{ t(templateAsParamLabelKey) }}</Button>
      </template>
      <Button v-if="batchInput" data-action="batch-input" @click="batchOpen = true">{{ t('serverStr.batchInput') }}</Button>
    </Space>
    <Table :columns="columns" :data-source="rows" :pagination="false" row-key="key" size="small">
      <template #emptyText>{{ t('commonStr.noData') }}</template>
      <template #bodyCell="{ column, record, index }">
        <template v-if="column.key === 'name'">
          <span v-if="record.templateValue" class="param-template-ref">
            {{ t('templateStr.template') }} <strong>{{ record.templateName }}</strong>
          </span>
          <Textarea
            v-else
            :value="record.name"
            :auto-size="autoSize"
            :aria-label="t('commonStr.name')"
            @update:value="(value: string) => update(index, { name: value })"
          />
        </template>
        <template v-else-if="column.key === 'value'">
          <Textarea
            v-if="!record.templateValue"
            :value="record.value"
            :auto-size="autoSize"
            :aria-label="t('commonStr.value')"
            @update:value="(value: string) => update(index, { value })"
          />
        </template>
        <template v-else-if="column.key === 'position'">
          <Select
            :value="record.position"
            :options="positionOptions"
            :aria-label="t('serverStr.paramPosition')"
            class="param-position"
            @update:value="(value: unknown) => update(index, { position: Number(value) === 1 ? 1 : 0 })"
          />
        </template>
        <Space v-else-if="column.key === 'operation'" :size="4">
          <Button size="small" danger @click="remove(index)">{{ t('commonStr.del') }}</Button>
          <Button size="small" @click="move(index, -1)">{{ t('commonStr.up') }}</Button>
          <Button size="small" @click="move(index, 1)">{{ t('commonStr.down') }}</Button>
        </Space>
      </template>
    </Table>
    <BatchInputModal
      v-if="batchInput"
      :open="batchOpen"
      :unbalanced-mode="batchInput"
      @apply="appendBatch"
      @close="batchOpen = false"
    />
    <TemplatePicker v-if="showTemplateButtons" :open="!!pickerMode" @select="onPick" @close="pickerMode = undefined" />
  </div>
</template>

<style scoped>
.param-toolbar { margin-bottom: 8px; }
.param-position { width: 100%; }
</style>
