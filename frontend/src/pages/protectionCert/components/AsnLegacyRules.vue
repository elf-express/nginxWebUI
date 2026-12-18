<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { Alert, Button, Switch, type TableColumnsType } from 'ant-design-vue'
import PlainTable from '../../../shared/components/PlainTable.vue'
import { confirmBatchDelete, confirmDelete } from '../../../shared/confirm'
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

function openModal(rule: AsnRuleRow | null): void {
  editing.value = rule
  modalOpen.value = true
}

function onSaved(): void {
  modalOpen.value = false
  void reload()
}

async function remove(ids: string[]): Promise<void> {
  await deleteAsnRules(ids)
  selected.value = selected.value.filter((id) => !ids.includes(id))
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
    <details v-if="rows.length">
      <summary style="cursor: pointer; color: #666">{{ t('asnStr.legacyTitle') }}</summary>
      <div v-if="superAdmin" style="display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0">
        <Button type="primary" size="small" data-action="asn-rule-add" @click="openModal(null)">{{ t('commonStr.add') }}</Button>
        <Button danger size="small" data-action="asn-rule-del-many" @click="confirmBatchDelete(selected, once(remove))">{{ t('commonStr.delAll') }}</Button>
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
            <Button size="small" data-action="asn-rule-edit" @click="openModal(asRow(record))">{{ t('commonStr.edit') }}</Button>
            <Button v-if="superAdmin" size="small" danger data-action="asn-rule-del" @click="confirmDelete(once(() => remove([asRow(record).id])))">{{ t('commonStr.del') }}</Button>
          </div>
        </template>
      </PlainTable>
    </details>
    <AsnRuleModal :open="modalOpen" :rule="editing" :readonly="!superAdmin" @saved="onSaved" @close="modalOpen = false" />
  </section>
</template>
