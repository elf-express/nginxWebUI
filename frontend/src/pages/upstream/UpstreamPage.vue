<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { CopyOutlined, DeleteOutlined, EditOutlined, EyeOutlined } from '@ant-design/icons-vue'
import { Button, Input, Switch, type TableColumnsType } from 'ant-design-vue'
import BlockEditorModal, { type BlockEditorOptions } from '../../shared/components/BlockEditorModal.vue'
import DescrModal from '../../shared/components/DescrModal.vue'
import IconAction from '../../shared/components/IconAction.vue'
import OrderButtons from '../../shared/components/OrderButtons.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import ReadOnlyConfigAlert from '../../shared/components/ReadOnlyConfigAlert.vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { usePagedList } from '../../shared/list/usePagedList'
import { notifyError } from '../../shared/notify'
import { useCanWrite } from '../../shared/useCanWrite'
import { fetchDetail, fetchPage, removeUpstreams, setMonitor, type UpstreamRow } from './api'
import MonitorModal from './MonitorModal.vue'
import { formatServerAddress, formatServerParams, monitorLabelKey, proxyTypeLabel, tacticsLabelKey } from './servers'
import UpstreamFormModal from './UpstreamFormModal.vue'

const keywords = ref('')
// 只有按搜尋鈕才套用（照舊頁：搜尋框按 Enter 無作用）
const appliedKeywords = ref('')
// 目前畫面上的列是用哪個關鍵字查到的：搜尋送出後、結果回來前，還是上一次的
const shownKeywords = ref('')
// superAdmin 是資料來源（遠端模式時是節點）回的，canWrite 是本機登入帳號的角色
const superAdmin = ref(false)
const { canWrite, roleSettled, loadRole } = useCanWrite()
/** 成功拿到過一次資料（空清單也算） */
const loaded = ref(false)
const upstreamMonitor = ref(false)
const list = usePagedList<UpstreamRow>(async (q) => {
  const data = await fetchPage(q, appliedKeywords.value)
  superAdmin.value = data.superAdmin === true
  upstreamMonitor.value = data.upstreamMonitor === true
  loaded.value = true
  return data
})

const columns = computed<TableColumnsType>(() => [
  { title: t('upstreamStr.proxyType'), key: 'proxyType', width: 100 },
  { title: t('commonStr.name'), key: 'name' },
  { title: t('commonStr.descr'), key: 'descr', width: 160 },
  { title: t('upstreamStr.strategy'), key: 'tactics', width: 110 },
  { title: t('upstreamStr.server'), key: 'servers' },
  ...(upstreamMonitor.value ? [{ title: t('upstreamStr.mailNotice'), key: 'monitor', width: 90 }] : []),
  // 6 顆 30px 按鈕、5 個 4px 間距，加左右內距各 12px
  { title: t('commonStr.operation'), key: 'operation', width: 224, customCell: () => ({ style: { paddingInline: '12px' } }) },
])

const selected = ref<string[]>([])
watch(() => list.records.value, () => {
  selected.value = []
  // patchRow 也會觸發：搜尋還沒回來或失敗時改寫的仍是舊的列；查詢成功時 loading 已先變回 false
  if (!list.loading.value && !list.loadError.value) shownKeywords.value = appliedKeywords.value
})
const busy = ref(false)
const descrId = ref<string>()
const previewId = ref<string>()
const monitorOpen = ref(false)
const form = ref<{ mode: 'add' | 'edit' | 'clone'; id?: string }>({ mode: 'add' })
const formOpen = ref(false)
const blockOptions = ref<BlockEditorOptions>({ kind: 'upstream', context: 'http-upstream' })
const blockOpen = ref(false)

function search() {
  appliedKeywords.value = keywords.value
  void list.goto(1)
}

// 有關鍵字（只有空白也算）時只看得到一部分，判斷不出整體第一筆與最後一筆，兩個都不停用
const isAt = (index: number, position: number) =>
  shownKeywords.value === '' && (list.curr.value - 1) * list.limit.value + index === position

function patchRow(id: string, patch: Partial<UpstreamRow>) {
  list.records.value = list.records.value.map(row => (row.id === id ? { ...row, ...patch } : row))
}

// 先改畫面再送出，失敗只把那一列改回原值（不重載整頁）
async function toggleMonitor(row: UpstreamRow, checked: boolean) {
  const previous = row.monitor
  const next = checked ? 1 : 0
  patchRow(row.id, { monitor: next })
  try {
    await setMonitor(row.id, next)
  } catch (error) {
    patchRow(row.id, { monitor: previous })
    notifyError(error)
  }
}

function openBlock(options: BlockEditorOptions) {
  // BlockEditorModal 會在 open 或 options 變動時重設草稿
  blockOptions.value = options
  blockOpen.value = true
}

function openForm(mode: 'add' | 'edit' | 'clone', id?: string) {
  form.value = { mode, id }
  formOpen.value = true
}

async function openEditor(id: string, clone: boolean) {
  if (busy.value) return
  busy.value = true
  try {
    const { upstream } = await fetchDetail(id)
    if (upstream.configMode === 'block') {
      openBlock({
        kind: 'upstream',
        id: clone ? '' : upstream.id,
        header: clone ? '' : 'upstream ' + upstream.name,
        body: upstream.rawContent ?? '',
        context: upstream.proxyType === 1 ? 'stream-upstream' : 'http-upstream',
      })
    } else {
      openForm(clone ? 'clone' : 'edit', upstream.id)
    }
  } catch (error) {
    notifyError(error)
  } finally {
    busy.value = false
  }
}

function clone(id: string) {
  confirmAction('serverStr.confirmClone', async () => {
    await openEditor(id, true)
  })
}

function removeOne(id: string) {
  confirmDelete(async () => {
    try {
      await removeUpstreams([id])
      await list.afterRemove(1)
    } catch (error) {
      // 被 TCP/UDP 反向代理引用時，後端訊息（upstreamStr.inUse + 名稱）直接顯示
      notifyError(error)
    }
  })
}

function removeMany() {
  confirmBatchDelete(selected.value, async (ids) => {
    try {
      await removeUpstreams(ids)
      await list.afterRemove(ids.length)
    } catch (error) {
      notifyError(error, 'commonStr.requestFailed')
    }
  })
}

function onSaved() {
  void list.reload()
}

function onConvert(options: BlockEditorOptions) {
  openBlock(options)
}

function descrSaved(id: string, descr: string) {
  patchRow(id, { descr })
}

const monitorClass = (status: number) => monitorLabelKey(status).split('.')[1]

onMounted(() => {
  void loadRole()
  void list.reload()
})
</script>

<template>
  <PageFrame title-key="menuStr.upstream" :load-error="list.loadError.value" @reload="list.reload">
    <template #toolbar>
      <template v-if="canWrite">
        <Button type="primary" :disabled="busy" data-action="add-block" @click="openBlock({ kind: 'upstream', context: 'http-upstream' })">{{ t('upstreamStr.addBlock') }}</Button>
        <Button :disabled="busy" data-action="add" @click="openForm('add')">{{ t('upstreamStr.add') }}</Button>
        <Button v-if="superAdmin" type="primary" data-action="monitor" @click="monitorOpen = true">{{ t('upstreamStr.upstreamMonitor') }}</Button>
        <Button danger :disabled="busy || list.loading.value" data-action="del-many" @click="removeMany">{{ t('commonStr.delAll') }}</Button>
      </template>
      <Input id="upstream-keywords" v-model:value="keywords" class="keywords" :aria-label="t('commonStr.search')" autocomplete="off" />
      <Button @click="search">{{ t('commonStr.search') }}</Button>
    </template>
    <ReadOnlyConfigAlert :show="loaded && roleSettled && !canWrite" />
    <!-- key：ant 的儲存格只照位置沿用，勾選欄出現時整列右移；名稱與描述的 span 不分 key 會沿用對方的節點與舊 class -->
    <PagedTable v-model:selected="selected" :selectable="canWrite" :columns="columns" :list="list">
      <template #bodyCell="{ column, record, index }">
        <template v-if="column.key === 'proxyType'">{{ proxyTypeLabel(record.proxyType) }}</template>
        <span v-else-if="column.key === 'name'" key="name" class="upstream-name">{{ record.name }}</span>
        <template v-else-if="column.key === 'descr'">
          <Button v-if="canWrite" type="link" class="descr-button" data-action="descr-edit" @click="descrId = record.id">
            <span v-if="record.descr" class="upstream-descr">{{ record.descr }}</span>
            <template v-else>{{ t('commonStr.edit') }}</template>
          </Button>
          <span v-else-if="record.descr" key="descr" class="upstream-descr">{{ record.descr }}</span>
        </template>
        <template v-else-if="column.key === 'tactics'">{{ t(tacticsLabelKey(record.tactics)) }}</template>
        <template v-else-if="column.key === 'servers'">
          <span v-if="record.configMode === 'block'" class="block-note">{{ t('blockEditorStr.monitor') }}</span>
          <template v-else>
            <div v-for="(server, i) in record.servers" :key="i" class="upstream-server">
              <span class="server-text">{{ [formatServerAddress(server), formatServerParams(server)].filter(Boolean).join(' ') }}</span>
              <span v-if="upstreamMonitor" class="server-status" :class="monitorClass(server.monitorStatus)">{{ t(monitorLabelKey(server.monitorStatus)) }}</span>
            </div>
          </template>
        </template>
        <Switch
          v-else-if="column.key === 'monitor'"
          :checked="record.monitor === 1"
          :disabled="!canWrite || record.configMode === 'block'"
          checked-children="ON"
          un-checked-children="OFF"
          :aria-label="t('upstreamStr.mailNotice')"
          @update:checked="(value: unknown) => toggleMonitor(record as UpstreamRow, value === true)"
        />
        <div v-else-if="column.key === 'operation'" class="actions">
          <IconAction :icon="EyeOutlined" :label="t('commonStr.preview')" data-action="preview" @click="previewId = record.id" />
          <template v-if="canWrite">
            <IconAction :icon="EditOutlined" :label="t('commonStr.edit')" :disabled="busy" data-action="edit" @click="openEditor(record.id, false)" />
            <IconAction :icon="CopyOutlined" :label="t('commonStr.clone')" :disabled="busy" data-action="clone" @click="clone(record.id)" />
            <IconAction :icon="DeleteOutlined" :label="t('commonStr.del')" danger data-action="del" @click="removeOne(record.id)" />
            <OrderButtons
              icon endpoint="/adminPage/upstream" :id="record.id" :up-count="1"
              :disable-up="isAt(index, 0)" :disable-down="isAt(index, list.count.value - 1)" @moved="list.reload"
            />
          </template>
        </div>
      </template>
    </PagedTable>
    <PreviewModal v-if="previewId" open type="upstream" :id="previewId" @close="previewId = undefined" />
    <!-- 只供寫入的視窗：不可寫時不掛載 -->
    <template v-if="canWrite">
      <UpstreamFormModal
        :open="formOpen"
        :mode="form.mode"
        :id="form.id"
        @saved="formOpen = false; onSaved()"
        @close="formOpen = false"
        @convert="onConvert"
      />
      <BlockEditorModal :open="blockOpen" :options="blockOptions" @saved="onSaved" @close="blockOpen = false" />
      <MonitorModal :open="monitorOpen" @saved="onSaved" @close="monitorOpen = false" />
      <DescrModal
        v-if="descrId"
        open
        endpoint="/adminPage/upstream"
        :id="descrId"
        title-key="upstreamStr.descr"
        @saved="descrSaved(descrId!, $event)"
        @close="descrId = undefined"
      />
    </template>
  </PageFrame>
</template>

<style scoped>
.keywords { width: 200px; }
.upstream-name { overflow-wrap: anywhere; }
.descr-button { height: auto; padding: 0; text-align: left; white-space: normal; }
.upstream-descr { white-space: pre-line; overflow-wrap: anywhere; }
.upstream-server { white-space: nowrap; }
.server-text { margin-right: 8px; }
.gray { color: #8c8c8c; }
.green { color: #389e0d; }
.red { color: #cf1322; }
.actions { display: flex; flex-wrap: nowrap; gap: 4px; }
</style>
