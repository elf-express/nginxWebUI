<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Alert, Button, Switch, message, type TableColumnsType } from 'ant-design-vue'
import PlainTable from '../../../shared/components/PlainTable.vue'
import { confirmBatchDelete } from '../../../shared/confirm'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { deleteAsnRules, fetchAsnRules, setAsnRuleEnable } from '../api'
import { createConfirmOnce } from '../confirmOnce'
import type { AsnRuleRow } from '../types'
import { useRows } from '../useRows'
import AsnRuleModal from './AsnRuleModal.vue'

defineProps<{ superAdmin: boolean }>()

const columns: TableColumnsType = [
  { title: t('asnStr.asn'), key: 'asn', dataIndex: 'asn', width: 140 },
  { title: t('asnStr.orgName'), key: 'orgName', dataIndex: 'orgName' },
  { title: t('asnStr.enable'), key: 'enable', width: 90 },
  { title: t('commonStr.operation'), key: 'operation', width: 180 },
]
const selectionLabels = { all: t('remoteStr.selectAll'), row: (row: AsnRuleRow) => row.asn }
const asRow = (record: unknown) => record as AsnRuleRow

const { rows, loadError, reload } = useRows(fetchAsnRules)
onMounted(reload)

// ── 啟用開關 ──
/** 送出中的開關 → 使用者切到的值；失敗時移除，畫面就回到原狀態 */
const pending = reactive(new Map<string, boolean>())

async function toggle(id: string, enable: boolean): Promise<void> {
  if (pending.has(id)) return
  pending.set(id, enable)
  try {
    await setAsnRuleEnable(id, enable)
    // 先更新本地的列：接下來的重讀失敗時，開關仍停在已存的狀態
    rows.value = rows.value.map((row) => (row.id === id ? { ...row, enable } : row))
  } catch (err) {
    notifyError(err)
  }
  pending.delete(id)
  void reload()
}

// ── 新增、編輯、刪除 ──
const selected = ref<string[]>([])
const modalOpen = ref(false)
const editing = ref<AsnRuleRow | null>(null)
const once = createConfirmOnce()
let request = 0
/** 最後一次重讀的規則 id */
let readingId: string | null = null
const modal = ref<InstanceType<typeof AsnRuleModal>>()
onBeforeUnmount(() => { request += 1 })

function openModal(rule: AsnRuleRow | null): void {
  editing.value = rule
  modalOpen.value = true
}

function add(): void {
  request += 1
  openModal(null)
}

// 同舊頁：開窗前先重讀，避免蓋掉別人剛存的修改。晚到的回應不能蓋掉之後的操作
async function edit(id: string): Promise<void> {
  const current = ++request
  readingId = id
  try {
    const latest = (await fetchAsnRules()) ?? []
    if (current !== request) return
    const rule = latest.find((row) => row.id === id)
    if (rule) {
      openModal(rule)
      return
    }
    message.error(t('commonStr.errorInfo'))
    void reload()
  } catch (err) {
    if (current === request) notifyError(err)
  }
}

function onSaved(): void {
  modalOpen.value = false
  void reload()
}

/** 確認框一開就作廢進行中的讀取，否則晚到的編輯窗會蓋住確認鈕；沒有勾選時不會開確認框，不作廢 */
function askRemove(ids: string[]): void {
  if (ids.length) request += 1
  confirmBatchDelete(ids, once(remove))
}

async function remove(ids: string[]): Promise<void> {
  // 確認框開著時才開始的讀取也作廢
  request += 1
  await deleteAsnRules(ids)
  selected.value = selected.value.filter((id) => !ids.includes(id))
  // 送出期間才點了已刪那筆的編輯：同樣作廢；別筆的編輯照常
  if (readingId !== null && ids.includes(readingId)) request += 1
  // 對話框開著已刪的那筆就關掉；存檔送出中則留給存檔的結果處理
  if (editing.value && ids.includes(editing.value.id) && !modal.value?.submitting) modalOpen.value = false
  void reload()
}
</script>

<template>
  <section class="asn-legacy">
    <Alert v-if="loadError" type="error" show-icon :message="t('commonStr.errorInfo')" style="margin-bottom: 8px">
      <template #action>
        <Button size="small" data-action="asn-rules-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <details v-if="rows.length || (superAdmin && !loadError)">
      <summary style="cursor: pointer; color: #52514E">{{ t('asnStr.legacyTitle') }}</summary>
      <div v-if="superAdmin" style="display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0">
        <Button type="primary" size="small" data-action="asn-rule-add" @click="add">{{ t('commonStr.add') }}</Button>
        <Button danger size="small" data-action="asn-rule-del-many" @click="askRemove(selected)">{{ t('commonStr.delAll') }}</Button>
      </div>
      <PlainTable
        v-model:selected="selected"
        :columns="columns"
        :records="rows"
        :selectable="superAdmin"
        :selection-labels="selectionLabels"
      >
        <template #bodyCell="{ column, record }">
          <Switch
            v-if="column.key === 'enable'"
            size="small"
            :checked="pending.get(asRow(record).id) ?? asRow(record).enable === true"
            :disabled="!superAdmin || pending.has(asRow(record).id)"
            :aria-label="`${t('asnStr.enable')} ${asRow(record).asn}`"
            @update:checked="(checked: unknown) => toggle(asRow(record).id, checked === true)"
          />
          <div v-else-if="column.key === 'operation'" style="display: flex; flex-wrap: wrap; gap: 8px">
            <Button size="small" data-action="asn-rule-edit" @click="edit(asRow(record).id)">{{ t('commonStr.edit') }}</Button>
            <Button v-if="superAdmin" size="small" danger data-action="asn-rule-del" @click="askRemove([asRow(record).id])">{{ t('commonStr.del') }}</Button>
          </div>
        </template>
      </PlainTable>
    </details>
    <AsnRuleModal ref="modal" :open="modalOpen" :rule="editing" :readonly="!superAdmin" @saved="onSaved" @close="modalOpen = false" />
  </section>
</template>
