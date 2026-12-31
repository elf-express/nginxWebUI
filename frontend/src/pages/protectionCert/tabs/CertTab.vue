<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Alert, Button, Input, Modal, Switch, type TableColumnsType } from 'ant-design-vue'
import OkModal from '../../../shared/components/OkModal.vue'
import PagedTable from '../../../shared/components/PagedTable.vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from '../../../shared/confirm'
import { ApiError, SessionExpiredError } from '../../../shared/http'
import { t } from '../../../shared/i18n'
import { usePagedList } from '../../../shared/list/usePagedList'
import { nodeOutdatedMessage } from '../../../shared/loadFailure'
import { isMissingEndpoint } from '../../../shared/missingEndpoint'
import { notifyError } from '../../../shared/notify'
import { applyCert, deleteCerts, downloadCert, fetchCertPage, fetchCertTxtValue, setCertAutoRenew } from '../api'
import { certDomainLabel, certRowActions, certTypeKey, dnsProviderLabel, formatCertTime, isAcmeCert } from '../certForm'
import CertFormModal from '../components/CertFormModal.vue'
import CertTxtModal from '../components/CertTxtModal.vue'
import { createConfirmOnce } from '../confirmOnce'
import type { CertRow, CertTxtRecord } from '../types'

defineProps<{ superAdmin: boolean }>()

const columns: TableColumnsType = [
  { title: t('certStr.domain'), key: 'domain', width: 180 },
  { title: t('certStr.getWay'), key: 'getWay', width: 100 },
  { title: t('certStr.dnsProvider'), key: 'dnsProvider', width: 130 },
  { title: t('certStr.signTime'), key: 'time', width: 240 },
  { title: t('certStr.certPath'), key: 'path', width: 260 },
  { title: t('certStr.isAuto'), key: 'autoRenew', width: 110 },
  { title: t('commonStr.operation'), key: 'operation', width: 300 },
]
const selectionLabels = { all: t('remoteStr.selectAll'), row: (row: CertRow) => `${t('certStr.domain')} ${row.domain ?? ''}` }
const asRow = (record: unknown) => record as CertRow

let active = true
onBeforeUnmount(() => { active = false })

// ── 列表與搜尋 ──
const keywords = ref('')
/** 按下搜尋時的關鍵字；翻頁沿用它，不受還沒送出的輸入影響 */
let applied = ''

/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
let latest = 0
const list = usePagedList<CertRow>(async (q) => {
  const request = ++latest
  outdated.value = null
  try {
    return await fetchCertPage({ ...q, keywords: applied })
  } catch (error) {
    // 舊版遠端節點沒有這個端點。分頁已卸載或已有較新的請求就不問、不顯示
    if (active && request === latest && isMissingEndpoint(error)) {
      const text = await nodeOutdatedMessage()
      if (active && request === latest) outdated.value = text
    }
    throw error
  }
})
const { loadError, reload } = list
onMounted(reload)

function search(): void {
  applied = keywords.value
  void list.goto(1)
}

// ── 自動續簽 ──
/** 使用者切過的開關值，蓋過列表讀到的值，直到列表重讀 */
const renewValues = reactive(new Map<string, boolean>())
const renewSaving = reactive(new Set<string>())
const isAutoRenew = (row: CertRow) => renewValues.get(row.id) ?? row.autoRenew === 1

async function toggleRenew(row: CertRow, on: boolean): Promise<void> {
  if (renewSaving.has(row.id)) return
  const before = isAutoRenew(row)
  renewSaving.add(row.id)
  renewValues.set(row.id, on)
  try {
    await setCertAutoRenew(row.id, on ? 1 : 0)
    // 存好之前就開始的讀取可能帶回舊值，重讀一次
    if (active && list.loading.value) void reload()
  } catch (err) {
    renewValues.set(row.id, before)
    if (active) notifyError(err)
  } finally {
    renewSaving.delete(row.id)
  }
}

// 換一批資料就清掉勾選與已存好的開關值
const selected = ref<string[]>([])
watch(list.records, () => {
  selected.value = []
  for (const id of renewValues.keys()) {
    if (!renewSaving.has(id)) renewValues.delete(id)
  }
})

// ── 表單 ──
const formOpen = ref(false)
const formMode = ref<'add' | 'edit' | 'clone'>('add')
const formId = ref<string>()
const formModal = ref<InstanceType<typeof CertFormModal>>()

function openForm(mode: 'add' | 'edit' | 'clone', id?: string): void {
  formMode.value = mode
  formId.value = id
  formOpen.value = true
}

// ── 確認框 ──
const once = createConfirmOnce()

/** 放棄讀取中的編輯，否則晚到的表單會蓋住確認框。開確認框時與確認時都要做 */
function dropReading(): void {
  if (formModal.value?.reading) formOpen.value = false
}

function confirmed<A extends unknown[]>(action: (...args: A) => Promise<void>) {
  return once(async (...args: A) => {
    dropReading()
    await action(...args)
  })
}

function askClone(id: string): void {
  dropReading()
  confirmAction('serverStr.confirmClone', confirmed(async () => openForm('clone', id)))
}

function askRemove(id: string): void {
  dropReading()
  confirmDelete(confirmed(() => remove([id])))
}

/** 沒有勾選時不會開確認框，讀取中的編輯照常 */
function askRemoveMany(): void {
  if (selected.value.length) dropReading()
  confirmBatchDelete(selected.value, confirmed(remove))
}

async function remove(ids: string[]): Promise<void> {
  await deleteCerts(ids)
  selected.value = selected.value.filter((id) => !ids.includes(id))
  // 送出期間才開了已刪那筆的表單（或還在讀取）就關掉；存檔送出中則留給存檔的結果處理
  if (formId.value && ids.includes(formId.value) && !formModal.value?.submitting) formOpen.value = false
  void list.afterRemove(ids.length)
}

// ── DNS 記錄 ──
const txtRecords = ref<CertTxtRecord[] | null>(null)
let txtRequest = 0

function askRecords(id: string): void {
  dropReading()
  confirmAction('certStr.hostRecords', confirmed(async () => {
    const current = ++txtRequest
    try {
      const records = await fetchCertTxtValue(id)
      if (active && current === txtRequest) txtRecords.value = records
    } catch (err) {
      if (active && current === txtRequest) throw err
    }
  }))
}

// ── 申請與續簽 ──
type ApplyType = 'issue' | 'renew'
const applyTexts = {
  issue: { title: 'commonStr.apply', confirm: 'certStr.confirm1', done: 'certStr.applySuccess' },
  renew: { title: 'certStr.renew', confirm: 'certStr.confirm2', done: 'certStr.renewSuccess' },
} as const
/** 申請中的憑證 id；後端同時只能跑一個 */
const applying = ref<string | null>(null)
/** 剛成功的是申請還是續簽；有值時顯示成功訊息 */
const doneType = ref<ApplyType | null>(null)

function askApply(id: string, type: ApplyType): void {
  dropReading()
  // 確認後立即關閉確認框：申請最長約 180 秒，在背景進行
  confirmAction(applyTexts[type].confirm, confirmed(async () => { void runApply(id, type) }))
}

async function runApply(id: string, type: ApplyType): Promise<void> {
  applying.value = id
  try {
    await applyCert(id, type)
    doneType.value = type
  } catch (err) {
    if (!active || err instanceof SessionExpiredError) return
    console.error(err)
    Modal.error({ content: (err instanceof ApiError && err.message) || t('commonStr.errorInfo') })
  } finally {
    applying.value = null
  }
}

function closeApplied(): void {
  doneType.value = null
  void reload()
}

// ── 列操作 ──
/** 申請中的那一列全部停用；申請與續簽鈕每一列都停用 */
function rowButtons(row: CertRow, superAdmin: boolean) {
  const { id } = row
  const can = certRowActions(row, superAdmin)
  const loading = applying.value === id
  const button = (show: boolean, action: string, text: string, run: () => void) => ({ show, action, text, run, loading: false, disabled: loading })
  const apply = (show: boolean, action: string, text: string, type: ApplyType) =>
    ({ show, action, text, run: () => askApply(id, type), loading, disabled: applying.value !== null })
  return [
    button(can.hostRecords, 'cert-records', 'certStr.hostRecords', () => askRecords(id)),
    apply(can.apply, 'cert-apply', 'commonStr.apply', 'issue'),
    apply(can.renew, 'cert-renew', 'certStr.renew', 'renew'),
    button(can.edit, 'cert-edit', 'commonStr.edit', () => openForm('edit', id)),
    button(can.download, 'cert-download', 'certStr.download', () => downloadCert(id)),
    button(can.clone, 'cert-clone', 'commonStr.clone', () => askClone(id)),
    button(can.del, 'cert-del', 'commonStr.del', () => askRemove(id)),
  ].filter((b) => b.show)
}
</script>

<template>
  <div class="cert-tab">
    <Alert v-if="loadError" type="error" show-icon :message="outdated ?? t('commonStr.errorInfo')" style="margin-top: 10px">
      <template #action>
        <Button size="small" data-action="cert-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <div class="cert-toolbar">
      <template v-if="superAdmin">
        <Button type="primary" size="small" data-action="cert-add" @click="openForm('add')">{{ t('certStr.add') }}</Button>
        <!-- 勾選的可能含申請中的那筆 -->
        <Button danger size="small" data-action="cert-del-many" :disabled="applying !== null" @click="askRemoveMany">{{ t('commonStr.delAll') }}</Button>
      </template>
      <Input v-model:value="keywords" size="small" style="width: 200px" :aria-label="t('certStr.domain')" @press-enter="search" />
      <Button size="small" data-action="cert-search" @click="search">{{ t('commonStr.search') }}</Button>
      <span class="cert-tips">{{ t('certStr.tips') }}</span>
    </div>
    <PagedTable
      v-model:selected="selected"
      :columns="columns"
      :list="list"
      :selectable="superAdmin"
      :selection-labels="selectionLabels"
      :scroll="{ x: 1320 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'domain'">{{ certDomainLabel(asRow(record)) }}</template>
        <template v-else-if="column.key === 'getWay'">{{ t(certTypeKey(asRow(record).type)) }}</template>
        <template v-else-if="column.key === 'dnsProvider'">{{ dnsProviderLabel(asRow(record)) }}</template>
        <template v-else-if="column.key === 'time'">
          <div v-if="asRow(record).makeTime != null">{{ t('certStr.signTime') }} : {{ formatCertTime(asRow(record).makeTime) }}</div>
          <div v-if="asRow(record).endTime != null">{{ t('certStr.endTime') }} : {{ formatCertTime(asRow(record).endTime) }}</div>
        </template>
        <template v-else-if="column.key === 'path'">
          <div>pem: {{ asRow(record).pem }}</div>
          <div>key: {{ asRow(record).key }}</div>
        </template>
        <template v-else-if="column.key === 'autoRenew'">
          <Switch
            v-if="isAcmeCert(asRow(record))"
            :checked="isAutoRenew(asRow(record))"
            :disabled="!superAdmin || renewSaving.has(asRow(record).id)"
            :aria-label="`${t('certStr.isAuto')} ${asRow(record).domain ?? ''}`"
            checked-children="ON"
            un-checked-children="OFF"
            @update:checked="toggleRenew(asRow(record), $event === true)"
          />
        </template>
        <div v-else-if="column.key === 'operation'" class="cert-actions">
          <Button
            v-for="b in rowButtons(asRow(record), superAdmin)"
            :key="b.action"
            size="small"
            :data-action="b.action"
            :danger="b.action === 'cert-del'"
            :loading="b.loading"
            :disabled="b.disabled"
            @click="b.run"
          >{{ t(b.text) }}</Button>
        </div>
      </template>
    </PagedTable>
    <CertFormModal
      ref="formModal"
      :open="formOpen"
      :mode="formMode"
      :cert-id="formId"
      :readonly="!superAdmin"
      @saved="reload"
      @close="formOpen = false"
    />
    <CertTxtModal :open="txtRecords !== null" :records="txtRecords ?? []" @close="txtRecords = null" />
    <OkModal v-if="doneType" open :title="t(applyTexts[doneType].title)" :submitting="false" @submit="closeApplied" @cancel="closeApplied">
      {{ t(applyTexts[doneType].done) }}
    </OkModal>
  </div>
</template>

<style scoped>
.cert-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0; }
.cert-tips { color: #52514E; }
.cert-actions { display: flex; flex-wrap: wrap; gap: 8px; }
:deep(.ant-table-cell) { overflow-wrap: anywhere; }
</style>
