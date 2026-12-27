<script setup lang="ts">
import { computed, onMounted, ref, type DirectiveBinding } from 'vue'
import { Alert, Button, Input, Modal, Switch, Tag, message, type TableColumnsType } from 'ant-design-vue'
import DescrModal from '../../shared/components/DescrModal.vue'
import OrderButtons from '../../shared/components/OrderButtons.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { usePagedList } from '../../shared/list/usePagedList'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { notifyError } from '../../shared/notify'
import { SERVER_BASE, fetchLocalSuperAdmin, fetchPage, isMissingEndpoint, removeServers, setEnable, testPorts } from './api'
import ServerFormModal from './ServerFormModal.vue'
import ImportModal from './ImportModal.vue'
import LocationSummary from './LocationSummary.vue'
import { listenText, proxyTypeLabel, serverHref, sslLines } from './rows'
import { EMPTY_OPTIONS, type ServerOptions, type ServerRow } from './types'

const keywords = ref('')
let appliedKeywords = ''
const selected = ref<string[]>([])
const options = ref<ServerOptions>(EMPTY_OPTIONS)
// undefined 表示節點資料還沒回來，此時不顯示唯讀提示。
const nodeSuperAdmin = ref<boolean>()
const localSuperAdmin = ref(false)
const localRoleSettled = ref(false)
const canWrite = computed(() => nodeSuperAdmin.value === true && localSuperAdmin.value)
/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
let latest = 0
const list = usePagedList<ServerRow>(async q => {
  const request = ++latest
  outdated.value = null
  try {
    const data = await fetchPage(q, appliedKeywords)
    // 與 usePagedList 同步，忽略過期回應中的下拉資料。
    if (request === latest) {
      const { upstreamList, upstreamTcpList, certList, passwordList } = data
      options.value = { upstreamList, upstreamTcpList, certList, passwordList }
      selected.value = []
      nodeSuperAdmin.value = data.superAdmin === true
    }
    return data
  } catch (error) {
    if (request === latest && isMissingEndpoint(error)) {
      const text = await nodeOutdatedMessage()
      // 問主控期間可能已有較新的請求
      if (request === latest) outdated.value = text
    }
    throw error
  }
})

const columns: TableColumnsType = [
  { title: t('serverStr.transpondType'), key: 'proxyType', width: 110 },
  { title: t('serverStr.listen'), key: 'listen' },
  { title: t('serverStr.serverName'), key: 'serverName' },
  { title: t('serverStr.sslOption'), key: 'ssl' },
  { title: t('serverStr.proxyTarget'), key: 'target' },
  { title: t('serverStr.status'), key: 'status', width: 105 },
  { title: t('serverStr.descr'), key: 'descr' },
  { title: t('commonStr.operation'), key: 'operation', width: 180 },
]
const selectionLabels = {
  all: t('remoteStr.selectAll'),
  row: (row: ServerRow) => `${t('serverStr.listen')} ${row.listen ?? ''}`,
}

const busy = ref(false)
const updating = ref(new Set<string>())
type FormMode = 'add' | 'edit' | 'clone'
const editor = ref<{ mode: FormMode; id?: string }>()

function openForm(mode: FormMode, id?: string) {
  editor.value = { mode, id }
}

function clone(id: string) {
  confirmAction('serverStr.confirmClone', async () => openForm('clone', id))
}

function saved() {
  editor.value = undefined
  void list.reload()
}

const importOpen = ref(false)
const previewRow = ref<ServerRow>()
const descrId = ref<string>()
const locationDescrId = ref<string>()

// OrderButtons 有兩個根按鈕，無法直接繼承 data-row-id。
function vRowActions(root: HTMLElement, { value }: DirectiveBinding<string>) {
  for (const button of root.querySelectorAll('button')) button.dataset.rowId = value
}

function search() {
  appliedKeywords = keywords.value
  void list.goto(1)
}

function patchRow(id: string, patch: Partial<ServerRow>) {
  list.records.value = list.records.value.map(row => row.id === id ? { ...row, ...patch } : row)
}

async function toggle(row: ServerRow, enable: boolean) {
  if (updating.value.has(row.id)) return
  updating.value.add(row.id)
  patchRow(row.id, { enable })
  try {
    await setEnable(row.id, enable)
  } catch (error) {
    patchRow(row.id, { enable: row.enable })
    notifyError(error)
  } finally {
    updating.value.delete(row.id)
  }
}

// confirmAction 統一處理請求例外與後端訊息。
async function runAction(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
  } finally {
    busy.value = false
  }
}

function remove(ids: string[]) {
  return runAction(async () => {
    await removeServers(ids)
    await list.afterRemove(ids.length)
  })
}

function checkPorts() {
  confirmAction('serverStr.testAllPort', () => runAction(async () => {
    const result = await testPorts()
    if (result.success) message.success(t('serverStr.noPortUsed'))
    else Modal.warning({ content: result.msg })
  }))
}

let latestRole = 0
async function loadLocalRole() {
  const request = ++latestRole
  // 失敗當唯讀，不影響列表。
  const superAdmin = await fetchLocalSuperAdmin().catch(() => false)
  if (request !== latestRole) return
  localSuperAdmin.value = superAdmin
  localRoleSettled.value = true
}

function load() {
  // 重載期間角色未知，先回到唯讀。
  nodeSuperAdmin.value = undefined
  localSuperAdmin.value = false
  localRoleSettled.value = false
  void loadLocalRole()
  void list.reload()
}

onMounted(load)
</script>

<template>
  <PageFrame title-key="menuStr.server" :load-error="list.loadError.value" :load-message="outdated" @reload="load">
    <template #toolbar>
      <template v-if="canWrite">
        <Button type="primary" data-action="add-server" :disabled="list.loading.value" @click="openForm('add')">{{ t('serverStr.add') }}</Button>
        <Button data-action="import" @click="importOpen = true">{{ t('serverStr.importServer') }}</Button>
      </template>
      <Button data-action="test-port" :disabled="busy" @click="checkPorts">{{ t('serverStr.testPort') }}</Button>
      <Button
        v-if="canWrite" danger data-action="del-all" :disabled="busy || list.loading.value"
        @click="confirmBatchDelete(selected, remove)"
      >
        {{ t('commonStr.delAll') }}
      </Button>
      <Input id="server-keywords" v-model:value="keywords" class="keywords" :aria-label="t('commonStr.search')" @pressEnter="search" />
      <Button data-action="search" @click="search">{{ t('commonStr.search') }}</Button>
    </template>

    <Alert
      v-if="nodeSuperAdmin !== undefined && localRoleSettled && !canWrite" type="info" show-icon
      :message="t('spaStr.readOnly')" style="margin-bottom: 12px"
    />
    <PagedTable
      v-model:selected="selected" :selectable="canWrite" :selection-labels="selectionLabels"
      :columns="columns" :list="list" class="server-list"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'proxyType'">{{ proxyTypeLabel(record.proxyType) }}</template>
        <template v-else-if="column.key === 'listen'">
          {{ listenText(record as ServerRow) }}
          <Tag v-if="record.listenValid === false" color="error" class="listen-invalid">{{ t('serverStr.listenInvalid') }}</Tag>
        </template>
        <template v-else-if="column.key === 'serverName'">
          <a
            v-if="serverHref(record as ServerRow)" :href="serverHref(record as ServerRow)!"
            target="_blank" rel="noopener noreferrer"
          >{{ record.serverName }}</a>
          <template v-else>{{ record.serverName || t('serverStr.all') }}</template>
        </template>
        <template v-else-if="column.key === 'ssl'">
          <div v-for="line in sslLines(record as ServerRow)" :key="line.key">
            {{ t(line.key) }}：{{ t(line.yes ? 'commonStr.yes' : 'commonStr.no') }}
          </div>
        </template>
        <LocationSummary v-else-if="column.key === 'target'" :row="record as ServerRow" :readonly="!canWrite" @edit-descr="locationDescrId = $event" />
        <Switch
          v-else-if="column.key === 'status'" :data-row-id="record.id" :aria-label="t('serverStr.status')"
          :checked="record.enable" :disabled="!canWrite || updating.has(record.id)"
          :checked-children="t('commonStr.open')" :un-checked-children="t('commonStr.close')"
          @update:checked="(value: unknown) => toggle(record as ServerRow, value === true)"
        />
        <template v-else-if="column.key === 'descr'">
          <Button
            v-if="canWrite" type="link" class="descr" data-action="descr" :data-row-id="record.id"
            style="white-space: pre-wrap" @click="descrId = record.id"
          >{{ record.descr || t('commonStr.edit') }}</Button>
          <span v-else style="white-space: pre-wrap">{{ record.descr }}</span>
        </template>
        <div v-else-if="column.key === 'operation'" v-row-actions="record.id" class="actions">
          <Button size="small" data-action="preview" @click="previewRow = record as ServerRow">
            {{ t('commonStr.preview') }}
          </Button>
          <template v-if="canWrite">
            <Button size="small" data-action="edit" @click="openForm('edit', record.id)">{{ t('commonStr.edit') }}</Button>
            <Button size="small" data-action="clone" @click="clone(record.id)">{{ t('commonStr.clone') }}</Button>
            <Button
              size="small" danger data-action="del" :disabled="busy || list.loading.value"
              @click="confirmDelete(() => remove([record.id]))"
            >{{ t('commonStr.del') }}</Button>
            <OrderButtons :endpoint="SERVER_BASE" :id="record.id" :up-count="1" @moved="list.reload" />
          </template>
        </div>
      </template>
    </PagedTable>

    <ServerFormModal v-if="editor" open :mode="editor.mode" :id="editor.id" :options="options" @saved="saved" @close="editor = undefined" />
    <PreviewModal
      v-if="previewRow" open type="server" :id="previewRow.id" :subtitle="previewRow.serverName?.trim() || undefined"
      @close="previewRow = undefined"
    />
    <DescrModal
      v-if="descrId" open wait-for-read :endpoint="SERVER_BASE" :id="descrId" title-key="serverStr.descr"
      @saved="patchRow(descrId!, { descr: $event })" @close="descrId = undefined"
    />
    <DescrModal
      v-if="locationDescrId" open wait-for-read :endpoint="SERVER_BASE" :id="locationDescrId"
      read-action="getLocationDescr" write-action="setLocationDescr" title-key="commonStr.descr"
      @saved="list.reload" @close="locationDescrId = undefined"
    />
    <ImportModal :open="importOpen" @imported="list.reload" @close="importOpen = false" />
  </PageFrame>
</template>

<style scoped>
.keywords { width: 200px; }
.server-list { overflow-x: auto; }
.server-list :deep(table) { min-width: 1080px; }
.server-list :deep(td) { overflow-wrap: anywhere; }
.listen-invalid { white-space: normal; }
.descr { text-align: left; padding: 0; height: auto; max-width: 100%; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
</style>
