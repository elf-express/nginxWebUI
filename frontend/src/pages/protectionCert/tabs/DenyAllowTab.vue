<script setup lang="ts">
import { ref } from 'vue'
import { Alert, Button, Tag, type TableColumnsType } from 'ant-design-vue'
import PlainTable from '../../../shared/components/PlainTable.vue'
import { confirmBatchDelete, confirmDelete } from '../../../shared/confirm'
import { t } from '../../../shared/i18n'
import { deleteDenyAllow, fetchDenyAllowDetail } from '../api'
import DenyAllowModal from '../components/DenyAllowModal.vue'
import type { DenyAllowDetail, DenyAllowRow, DenyAllowType } from '../types'

defineProps<{ type: DenyAllowType; rows: DenyAllowRow[]; superAdmin: boolean }>()
const emit = defineEmits<{ 'reload-page-data': [] }>()

const selected = ref<string[]>([])
const modalOpen = ref(false)
const detail = ref<DenyAllowDetail | null>(null)
/** 讀取失敗的名單 id；有值時顯示錯誤與重新載入 */
const failedId = ref<string | null>(null)
let request = 0

const columns: TableColumnsType = [
  { title: t('denyAllowStr.name'), key: 'name' },
  { title: t('denyAllowStr.ipCount'), key: 'ipCount', dataIndex: 'ipCount' },
  { title: t('denyAllowStr.lastFetchAt'), key: 'lastFetchAt' },
  { title: t('denyAllowStr.scope'), key: 'scope' },
  { title: t('commonStr.operation'), key: 'operation' },
]
const selectionLabels = { all: t('remoteStr.selectAll'), row: (row: DenyAllowRow) => row.name }

const asRow = (record: unknown) => record as DenyAllowRow

function openModal(next: DenyAllowDetail | null): void {
  failedId.value = null
  detail.value = next
  modalOpen.value = true
}

function add(): void {
  request += 1
  openModal(null)
}

// 只採用最後一次點擊的結果：晚到的回應不能蓋掉之後開的對話框
async function edit(id: string): Promise<void> {
  const current = ++request
  let loaded: DenyAllowDetail | null = null
  try {
    // 遠端舊版節點找不到時回 success:true 而沒有 obj，同樣當失敗
    loaded = (await fetchDenyAllowDetail(id)) ?? null
  } catch (err) {
    console.error(err)
  }
  if (current !== request) return
  if (loaded) openModal(loaded)
  else failedId.value = id
}

async function remove(ids: string[]): Promise<void> {
  await deleteDenyAllow(ids)
  selected.value = []
  emit('reload-page-data')
}

function onSaved(): void {
  modalOpen.value = false
  emit('reload-page-data')
}
</script>

<template>
  <div class="deny-allow-tab">
    <Alert v-if="failedId !== null" type="error" show-icon :message="t('commonStr.errorInfo')" style="margin-top: 10px">
      <template #action>
        <Button size="small" data-action="da-reload" @click="edit(failedId)">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0">
      <template v-if="superAdmin">
        <Button type="primary" size="small" data-action="da-add" @click="add">{{ t('commonStr.add') }}</Button>
        <Button danger size="small" data-action="da-del-many" @click="confirmBatchDelete(selected, remove)">{{ t('commonStr.delAll') }}</Button>
      </template>
      <span style="color: #666">{{ t('denyAllowStr.globalNote') }}</span>
    </div>
    <PlainTable
      v-model:selected="selected"
      :columns="columns"
      :records="rows"
      :selectable="superAdmin"
      :selection-labels="selectionLabels"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">{{ asRow(record).name }}</template>
        <template v-else-if="column.key === 'lastFetchAt'">
          <span style="color: #666">{{ asRow(record).lastFetchAtStr || t('denyAllowStr.neverFetched') }}</span>
        </template>
        <Tag v-else-if="column.key === 'scope'" color="green">{{ t('denyAllowStr.globalScope') }}</Tag>
        <div v-else-if="column.key === 'operation'" style="display: flex; flex-wrap: wrap; gap: 8px">
          <Button size="small" data-action="da-edit" @click="edit(asRow(record).id)">{{ t('commonStr.edit') }}</Button>
          <Button v-if="superAdmin" size="small" danger data-action="da-del" @click="confirmDelete(() => remove([asRow(record).id]))">{{ t('commonStr.del') }}</Button>
        </div>
      </template>
    </PlainTable>
    <DenyAllowModal :open="modalOpen" :type="type" :detail="detail" :super-admin="superAdmin" @saved="onSaved" @close="modalOpen = false" />
  </div>
</template>
