<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { DeleteOutlined, EditOutlined, EyeOutlined } from '@ant-design/icons-vue'
import { Button, Collapse, CollapsePanel, Empty, Tag, type TableColumnsType } from 'ant-design-vue'
import IconAction from '../../shared/components/IconAction.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PlainTable from '../../shared/components/PlainTable.vue'
import ReadOnlyConfigAlert from '../../shared/components/ReadOnlyConfigAlert.vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { useCanWrite } from '../../shared/useCanWrite'
import { fetchDetail, fetchPageData, removeTemplates, type TemplateDetail, type TemplatePageData, type TemplateRow } from './api'
import { DEF_LABELS, isDefTag, parseDefs } from './def'
import TemplateFormModal from './TemplateFormModal.vue'
import TemplateViewModal from './TemplateViewModal.vue'

const columns: TableColumnsType = [
  { title: t('commonStr.name'), key: 'name', ellipsis: true },
  { title: t('templateStr.paramCount'), dataIndex: 'paramCount', width: 110, align: 'center' },
  { title: t('templateStr.def'), key: 'def', width: 260 },
  { title: t('commonStr.operation'), key: 'operation', width: 96, customCell: () => ({ style: { paddingInline: '12px' } }) },
]

const data = ref<TemplatePageData>()
const loadError = ref(false)
const activeKey = ref<string[]>([])
/** 每組各自的勾選（表頭勾選即組全選） */
const selected = ref<Record<string, string[]>>({})
/** undefined：關閉；{ detail: undefined }：新增 */
const editing = ref<{ detail?: TemplateDetail }>()
const loadingDetail = ref(false)
const { canWrite, roleSettled, loadRole } = useCanWrite()
/** 唯讀檢視；seq 每次開窗遞增並當 key，同一列連開兩次也是兩個視窗 */
const viewing = ref<{ row: TemplateRow; seq: number }>()
let viewSeq = 0
const pageRef = ref<HTMLElement>()

async function load(): Promise<void> {
  try {
    const next = await fetchPageData()
    data.value = next
    loadError.value = false
    activeKey.value = next.groups.map(group => group.groupName)
    selected.value = Object.fromEntries(next.groups.map(group => [group.groupName, []]))
  } catch {
    loadError.value = true
  }
}

function defLabel(value: string): string {
  return isDefTag(value) ? t(DEF_LABELS[value]) : value
}

async function edit(id: string) {
  loadingDetail.value = true
  try {
    editing.value = { detail: await fetchDetail(id) }
  } catch (error) {
    notifyError(error)
  } finally {
    loadingDetail.value = false
  }
}

function view(row: TemplateRow) {
  viewing.value = { row, seq: ++viewSeq }
}

/** 關閉檢視並把焦點放到同一列的按鈕；畫面更新前又開了另一個檢視就不搶焦點 */
async function closeView(action: 'tpl-view' | 'edit') {
  const id = viewing.value?.row.id
  if (id === undefined) return
  viewing.value = undefined
  await nextTick()
  if (viewing.value) return
  const row = [...pageRef.value?.querySelectorAll<HTMLElement>('tr[data-row-key]') ?? []].find(tr => tr.dataset.rowKey === id)
  row?.querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus()
}

// 角色確認是超管：檢視入口換成編輯，開著的檢視跟著關閉
watch(canWrite, (writable) => {
  if (writable) void closeView('edit')
})

function saved() {
  editing.value = undefined
  void load()
}

function removeOne(row: TemplateRow) {
  const run = async () => {
    await removeTemplates([row.id])
    await load()
  }
  if (row.refCount > 0) {
    confirmAction('templateStr.confirmDelWithRefs', run, [row.refCount])
  } else {
    confirmDelete(run)
  }
}

function removeMany() {
  const picked = new Set(Object.values(selected.value).flat())
  const rows = (data.value?.groups ?? []).flatMap(group => group.templates).filter(row => picked.has(row.id))
  // 每個參數只指向一個模板，直接加總各模板的引用數
  const refs = rows.reduce((sum, row) => sum + row.refCount, 0)
  const onOk = async (ids: string[]) => {
    try {
      await removeTemplates(ids)
    } catch (error) {
      notifyError(error, 'commonStr.requestFailed')
      return
    }
    await load()
  }
  confirmBatchDelete(rows.map(row => row.id), onOk, refs > 0 ? { key: 'templateStr.confirmDelWithRefs', args: [refs] } : undefined)
}

onMounted(() => {
  void loadRole()
  void load()
})
</script>

<template>
  <PageFrame title-key="menuStr.template" :load-error="loadError" @reload="load">
    <template v-if="canWrite" #toolbar>
      <Button type="primary" :disabled="loadingDetail" data-action="add" @click="editing = {}">{{ t('templateStr.add') }}</Button>
      <Button danger :disabled="loadingDetail" data-action="del-many" @click="removeMany">{{ t('commonStr.delAll') }}</Button>
    </template>
    <div v-if="data" ref="pageRef">
      <ReadOnlyConfigAlert :show="roleSettled && !canWrite" />
      <Empty v-if="!data.groups.length" :description="t('commonStr.noData')" />
      <Collapse v-else v-model:active-key="activeKey">
        <CollapsePanel v-for="group in data.groups" :key="group.groupName">
          <template #header>
            <span class="group-title">{{ group.displayName }}</span>
            <Tag class="group-count">{{ group.templates.length }}</Tag>
            <span class="group-desc">{{ group.description }}</span>
          </template>
          <PlainTable v-model:selected="selected[group.groupName]" :selectable="canWrite" :columns="columns" :records="group.templates">
            <template #bodyCell="{ column, record }">
              <span v-if="column.key === 'name'" class="template-name" :title="record.name">{{ record.name }}</span>
              <template v-else-if="column.key === 'def'">
                <template v-if="parseDefs(record.def).length">
                  <Tag v-for="(value, i) in parseDefs(record.def)" :key="i" color="cyan" :title="value">{{ defLabel(value) }}</Tag>
                </template>
                <span v-else class="def-none">{{ t('templateStr.defNone') }}</span>
              </template>
              <div v-else-if="column.key === 'operation'" class="actions">
                <template v-if="canWrite">
                  <IconAction :icon="EditOutlined" :label="t('commonStr.edit')" :disabled="loadingDetail" data-action="edit" @click="edit(record.id)" />
                  <IconAction :icon="DeleteOutlined" :label="t('commonStr.del')" danger :disabled="loadingDetail" data-action="del" @click="removeOne(record as TemplateRow)" />
                </template>
                <IconAction v-else :icon="EyeOutlined" :label="t('templateStr.view')" data-action="tpl-view" @click="view(record as TemplateRow)" />
              </div>
            </template>
          </PlainTable>
        </CollapsePanel>
      </Collapse>
      <TemplateFormModal
        v-if="canWrite && editing"
        :detail="editing.detail"
        :group-options="data.groupOptions"
        @saved="saved"
        @cancel="editing = undefined"
      />
      <TemplateViewModal
        v-if="viewing"
        :key="viewing.seq"
        :row="viewing.row"
        :group-i18n="data.groupI18n"
        @close="closeView('tpl-view')"
      />
    </div>
  </PageFrame>
</template>

<style scoped>
.group-title { font-weight: 500; }
.group-count { margin-left: 8px; }
.group-desc { margin-left: 10px; font-size: 12px; color: #737373; }
.def-none { color: #737373; }
.actions { display: flex; flex-wrap: nowrap; gap: 4px; }
:deep(.ant-tag) { margin-inline-end: 4px; }
</style>
