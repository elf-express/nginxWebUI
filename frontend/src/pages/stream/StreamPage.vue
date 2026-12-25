<script setup lang="ts">
import { onMounted, ref, watch, type CSSProperties } from 'vue'
import { Button, type TableColumnsType } from 'ant-design-vue'
import BlockEditorModal, { type BlockEditorOptions } from '../../shared/components/BlockEditorModal.vue'
import OrderButtons from '../../shared/components/OrderButtons.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import PlainTable from '../../shared/components/PlainTable.vue'
import ReadOnlyConfigAlert from '../../shared/components/ReadOnlyConfigAlert.vue'
import TemplatePicker from '../../shared/components/TemplatePicker.vue'
import { confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import type { TemplateOption } from '../../shared/templates'
import { useCanWrite } from '../../shared/useCanWrite'
import { addFromTemplate, fetchDetail, fetchStreams, removeStreams, type StreamRow } from './api'
import DirectiveModal from './DirectiveModal.vue'
import GuideModal from './GuideModal.vue'

const columns: TableColumnsType = [
  { title: t('commonStr.name'), key: 'name', width: '20%' },
  { title: t('commonStr.value'), key: 'value', width: '50%' },
  { title: t('commonStr.operation'), key: 'operation', width: 300 },
]

// 區塊內容照原樣顯示：保留空白與 tab、不換行，過長時橫向捲動
const rawStyle: CSSProperties = { margin: 0, whiteSpace: 'pre', overflowX: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }

const records = ref<StreamRow[]>([])
const loading = ref(false)
const loadError = ref(false)
/** 成功拿到過一次資料（空清單也算） */
const loaded = ref(false)
const { canWrite, roleSettled, loadRole } = useCanWrite()
const selected = ref<string[]>([])
watch(records, () => { selected.value = [] })
const busy = ref(false)
// BlockEditorModal 監看 options，必須存在 ref，不能在 template 寫物件字面值
const blockOptions = ref<BlockEditorOptions>({ kind: 'stream', context: 'stream-child' })
const blockOpen = ref(false)
const directiveRow = ref<StreamRow>()
const directiveOpen = ref(false)
const guideOpen = ref(false)
const pickerOpen = ref(false)
const previewOpen = ref(false)

async function load(): Promise<void> {
  loading.value = true
  try {
    records.value = await fetchStreams()
    loaded.value = true
    loadError.value = false
  } catch {
    loadError.value = true
  } finally {
    loading.value = false
  }
}

function openBlock(options: BlockEditorOptions) {
  blockOptions.value = options
  blockOpen.value = true
}

function openDirective(row?: StreamRow) {
  directiveRow.value = row
  directiveOpen.value = true
}

async function edit(id: string) {
  if (busy.value) return
  busy.value = true
  try {
    const row = await fetchDetail(id)
    if (row.configMode === 'block') {
      openBlock({ kind: 'stream', id: row.id, header: row.name, body: row.rawContent ?? '', context: 'stream-child' })
    } else {
      openDirective(row)
    }
  } catch (error) {
    notifyError(error)
  } finally {
    busy.value = false
  }
}

function removeOne(id: string) {
  confirmDelete(async () => {
    await removeStreams([id])
    await load()
  })
}

function removeMany() {
  confirmBatchDelete(selected.value, async (ids) => {
    try {
      await removeStreams(ids)
      await load()
    } catch (error) {
      notifyError(error, 'commonStr.requestFailed')
    }
  })
}

function directiveSaved() {
  directiveOpen.value = false
  void load()
}

function guideSaved() {
  guideOpen.value = false
  void load()
}

async function addTemplate(template: TemplateOption) {
  try {
    await addFromTemplate(template.id)
    await load()
  } catch (error) {
    notifyError(error)
  }
}

onMounted(() => {
  void loadRole()
  void load()
})
</script>

<template>
  <PageFrame title-key="menuStr.stream" :load-error="loadError" @reload="load">
    <template #toolbar>
      <template v-if="canWrite">
        <Button type="primary" :disabled="busy" data-action="add-block" @click="openBlock({ kind: 'stream', context: 'stream-child' })">{{ t('stream.add') }}</Button>
        <Button :disabled="busy" data-action="add" @click="openDirective()">{{ t('blockEditorStr.addDirective') }}</Button>
        <Button :disabled="busy" data-action="guide" @click="guideOpen = true">{{ t('httpStr.guide') }}</Button>
        <Button :disabled="busy" data-action="pick-template" @click="pickerOpen = true">{{ t('upstreamStr.selectTemplateAsParam') }}</Button>
      </template>
      <Button type="primary" :disabled="busy" data-action="preview" @click="previewOpen = true">{{ t('commonStr.preview') }}</Button>
      <Button v-if="canWrite" danger :disabled="busy || loading" data-action="del-many" @click="removeMany">{{ t('commonStr.delAll') }}</Button>
    </template>
    <ReadOnlyConfigAlert :show="loaded && roleSettled && !canWrite" />
    <!-- fixed：欄寬不隨內容撐開，區塊長行改在 pre 內橫向捲動 -->
    <PlainTable v-model:selected="selected" :selectable="canWrite" table-layout="fixed" :columns="columns" :records="records" :loading="loading">
      <template #bodyCell="{ column, record }">
        <span v-if="column.key === 'name'" class="stream-name">{{ record.name }}</span>
        <template v-else-if="column.key === 'value'">
          <pre v-if="record.configMode === 'block'" class="stream-raw" :style="rawStyle">{{ record.rawContent ?? '' }}</pre>
          <span v-else class="stream-value">{{ record.value ?? '' }}</span>
        </template>
        <div v-else-if="column.key === 'operation'" class="actions">
          <template v-if="canWrite">
            <Button size="small" :disabled="busy" data-action="edit" @click="edit(record.id)">{{ t('commonStr.edit') }}</Button>
            <Button size="small" danger data-action="del" @click="removeOne(record.id)">{{ t('commonStr.del') }}</Button>
            <OrderButtons endpoint="/adminPage/stream" :id="record.id" :up-count="-1" @moved="load" />
          </template>
        </div>
      </template>
    </PlainTable>
    <!-- 只供寫入的視窗：不可寫時不掛載 -->
    <template v-if="canWrite">
      <BlockEditorModal :open="blockOpen" :options="blockOptions" @saved="load" @close="blockOpen = false" />
      <DirectiveModal :open="directiveOpen" :row="directiveRow" @saved="directiveSaved" @close="directiveOpen = false" />
      <GuideModal :open="guideOpen" @saved="guideSaved" @close="guideOpen = false" />
      <TemplatePicker :open="pickerOpen" @select="addTemplate" @close="pickerOpen = false" />
    </template>
    <PreviewModal v-if="previewOpen" open type="stream" @close="previewOpen = false" />
  </PageFrame>
</template>

<style scoped>
.stream-name { overflow-wrap: anywhere; }
.stream-value { overflow-wrap: anywhere; }
.stream-raw { max-width: 100%; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
</style>
