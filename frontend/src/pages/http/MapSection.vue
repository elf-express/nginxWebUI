<script setup lang="ts">
import { ref } from 'vue'
import { Button, Tag, Switch } from 'ant-design-vue'
import PlainTable from '../../shared/components/PlainTable.vue'
import BlockEditorModal, { type BlockEditorOptions } from '../../shared/components/BlockEditorModal.vue'
import { notifyError } from '../../shared/notify'
import { t } from '../../shared/i18n'
import type { HttpMapRow } from './types'
import { fetchMapDetail } from './api'
import { useHttpRows } from './view'

const props = defineProps<{ maps: HttpMapRow[]; canWrite: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const { columns, pending, toggle, remove } = useHttpRows(
  () => emit('changed'),
  () => props.maps,
)
const defaults: BlockEditorOptions = { kind: 'http', context: 'http-map', header: 'map ' }
const options = ref<BlockEditorOptions>(defaults)
const open = ref(false)
const mapRow = (row: HttpMapRow) => ({ 'data-map-id': row.id })
let latest = 0
async function edit(id?: string) {
  const request = ++latest
  try {
    if (id) {
      const detail = await fetchMapDetail(id)
      if (request !== latest) return
      options.value = {
        ...defaults,
        id,
        header: detail.header,
        body: detail.body,
        convertLegacy: detail.legacy,
      }
    } else options.value = { ...defaults }
    open.value = true
  } catch (error) {
    if (request === latest) notifyError(error)
  }
}
</script>
<template>
  <section data-map-section>
    <h2>
      {{ t('httpMapStr.title') }} <Tag>{{ maps.length }}</Tag>
    </h2>
    <p>{{ t('httpMapStr.desc') }}</p>
    <Button v-if="canWrite" data-action="map-add" @click="edit()">{{ t('httpMapStr.add') }}</Button>
    <PlainTable
      :columns="columns"
      :records="maps"
      :custom-row="mapRow"
      table-layout="fixed"
      :scroll="{ x: 760 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">
          <code class="map-header">{{ record.header }}</code>
          <Tag v-if="record.legacy" color="orange" class="map-legacy" :title="t('httpMapStr.legacyTip')">{{
            t('httpMapStr.legacy')
          }}</Tag>
        </template>
        <pre v-else-if="column.key === 'value'" class="map-body">{{ record.body }}</pre>
        <Switch
          v-else-if="column.key === 'status'"
          :aria-label="t('serverStr.status')"
          :checked="pending.get(record.id) ?? record.enable"
          :disabled="!canWrite || pending.has(record.id)"
          :checked-children="t('commonStr.open')"
          :un-checked-children="t('commonStr.close')"
          @change="toggle(record.id, !!$event)"
        />
        <template v-else-if="canWrite">
          <Button data-action="map-edit" size="small" @click="edit(record.id)">{{
            t('commonStr.edit')
          }}</Button>
          <Button danger data-action="map-del" size="small" @click="remove(record.id)">{{
            t('commonStr.del')
          }}</Button>
        </template>
      </template>
    </PlainTable>
    <BlockEditorModal :open="open" :options="options" @close="open = false" @saved="emit('changed')" />
  </section>
</template>
<style scoped>
section {
  margin-top: 24px;
}
.map-header {
  overflow-wrap: anywhere;
}
.map-body {
  margin: 0;
  overflow-x: auto;
  white-space: pre;
}
button + button {
  margin-left: 8px;
}
[data-action='map-add'] {
  margin-bottom: 12px;
}
</style>
