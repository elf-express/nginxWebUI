<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Alert, Button, Switch, Tag, Typography } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PlainTable from '../../shared/components/PlainTable.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import { confirmAction, confirmDelete } from '../../shared/confirm'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { buildTree, descendantIds, toPickerNodes, type PickerNode } from '../../shared/tree'
import CmdModal from './CmdModal.vue'
import AsycModal from './AsycModal.vue'
import NginxMonitorModal from './NginxMonitorModal.vue'
import GroupFormModal from './GroupFormModal.vue'
import ServerFormModal from './ServerFormModal.vue'
import HaEnableModal from './HaEnableModal.vue'
import HaStatusPanel from './HaStatusPanel.vue'
import {
  changeTo, delGroup, delRemote, fetchDetail, fetchGroupDetail, fetchGroupTree, fetchPageData,
  fetchRows, readLocalConf, readRemoteConf, setMonitor,
} from './api'
import { fetchHaStatus } from './haApi'
import { directCounts, haRowState, nginxState, rowActions, statusState } from './rows'
import type { GroupForm, HaStatus, RemotePageData, RemoteRow, ServerForm } from './types'

const page = ref<RemotePageData>()
const cmdOpen = ref(false)
const asycOpen = ref(false)
const monitorOpen = ref(false)
const rows = ref<RemoteRow[]>([])
const loadError = ref(false)
const preview = ref<string>()
const groupTree = ref<PickerNode[]>([])
const server = ref<ServerForm | null>(null)
const group = ref<GroupForm | null>(null)
const disabledValues = ref<string[]>([])
const dialog = ref<'server' | 'group'>()
const opening = ref(false)
const pending = ref(new Set<string>())

async function load() {
  void readHa()
  try {
    const [data, list] = await Promise.all([fetchPageData(), fetchRows()])
    page.value = data
    rows.value = list
    loadError.value = false
  } catch {
    loadError.value = true
  }
}
onMounted(load)

async function refreshRows() {
  dialog.value = undefined
  try {
    rows.value = await fetchRows()
  } catch (error) {
    notifyError(error)
    loadError.value = true
  }
}

const HA_POLL_MS = 30_000
const haStatus = shallowRef<HaStatus | null>(null)
/** 再上一次成功讀到的狀態 */
const haPrev = shallowRef<HaStatus | null>(null)
const haAfterSync = ref(false)
const haLoadError = ref(false)
const haOpen = ref(false)
const haRow = shallowRef<RemoteRow | null>(null)
const haPanel = ref<InstanceType<typeof HaStatusPanel> | null>(null)
const haEnabled = computed(() => !!haStatus.value?.enabled)
const haPeerId = computed(() => {
  const status = haStatus.value
  return status?.enabled && status.peer?.enabled !== false ? status.peerId ?? '' : ''
})
// 不放進 records：records 一重算，表格就會把收合的分組全部展開
const haState = (record: Record<string, unknown>) => haRowState(record as unknown as RemoteRow, {
  superAdmin: !!page.value?.superAdmin, haEnabled: haEnabled.value, haPeerId: haPeerId.value,
})

/** 只採用最後發出的那一次；停用前發出的讀取晚回來時是舊狀態 */
let haRequest = 0
let haReading = false
/** 同步完還沒有成功讀到狀態 */
let haSynced = false
async function readHa(afterSync = false) {
  const request = ++haRequest
  haReading = true
  if (afterSync) haSynced = true
  try {
    const status = await fetchHaStatus()
    if (request !== haRequest) return
    haPrev.value = haStatus.value
    haStatus.value = status ?? null
    haAfterSync.value = haSynced
    haSynced = false
    haLoadError.value = false
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (request === haRequest && !(e instanceof SessionExpiredError)) haLoadError.value = true
  } finally {
    if (request === haRequest) haReading = false
  }
}

let haTimer: ReturnType<typeof setInterval> | undefined
watch(haEnabled, enabled => {
  clearInterval(haTimer)
  if (!enabled) return
  haTimer = setInterval(() => {
    if (!haReading) void readHa()
  }, HA_POLL_MS)
  // 入口鈕即將停用，焦點留在上面會掉到 body
  if ((document.activeElement as HTMLElement | null)?.dataset.action === 'ha-enable') void nextTick(focusHaPanel)
})
onBeforeUnmount(() => {
  clearInterval(haTimer)
  haRequest++
})

const focusHaPanel = () => haPanel.value?.$el.focus()
let haEntry: HTMLButtonElement | undefined
/** 啟用成功觸發的那次讀取 */
let haEnabledRequest = 0
function openHa(id: string, event: MouseEvent) {
  haRow.value = rows.value.find(row => row.id === id) ?? null
  haEntry = event.currentTarget as HTMLButtonElement
  // 啟用前的同步與接下來這一組配對無關
  haSynced = false
  haOpen.value = true
}
function onHaEnabled() {
  void readHa()
  haEnabledRequest = haRequest
}
function closeHa() {
  haOpen.value = false
  // 啟用逾時或斷線時後端可能已經啟用，更早發出的讀取可能是舊狀態；只有啟用成功後的那次還在讀才不必重讀
  if (!(haReading && haRequest === haEnabledRequest)) void readHa()
  void nextTick(() => haEntry?.isConnected && !haEntry.disabled ? haEntry.focus() : focusHaPanel())
}

const columns = [
  { title: t('remoteStr.alias'), dataIndex: 'descr' },
  { title: t('remoteStr.addr'), key: 'addr' },
  { title: t('remoteStr.version'), dataIndex: 'version' },
  { title: t('remoteStr.system'), dataIndex: 'system' },
  { title: t('remoteStr.nginxCol'), key: 'nginx' },
  { title: t('commonStr.status'), key: 'status' },
  { title: t('remoteStr.mailNotice'), key: 'monitor' },
  { title: t('remoteStr.select'), key: 'select' },
  { title: t('commonStr.operation'), key: 'actions' },
]
const records = computed(() => buildTree(rows.value.map(row => ({
  ...row,
  states: { nginx: nginxState(row), status: statusState(row) },
  actions: rowActions(row, page.value!),
}))))

async function toggleMonitor(id: string, on: boolean) {
  const row = rows.value.find(item => item.id === id)
  if (!row || pending.value.has(id)) return
  pending.value.add(id)
  const previous = row.monitor
  row.monitor = on ? 1 : 0
  try {
    await setMonitor(id, on)
  } catch (error) {
    row.monitor = previous
    notifyError(error)
  } finally {
    pending.value.delete(id)
  }
}

function change(id: string) {
  confirmAction('remoteStr.confirmChange', async () => {
    await changeTo(id)
    window.location.reload()
  })
}

let previewRequest = 0
async function seeConf(id: string) {
  const request = ++previewRequest
  try {
    const text = id === 'local' ? await readLocalConf() : await readRemoteConf(id)
    if (request === previewRequest) preview.value = text
  } catch (error) {
    if (request === previewRequest) notifyError(error)
  }
}

async function openForm(kind: 'server' | 'group', id?: string) {
  if (opening.value) return
  opening.value = true
  try {
    const [tree, serverDetail, groupDetail] = await Promise.all([
      fetchGroupTree(),
      id && kind === 'server' ? fetchDetail(id) : null,
      id && kind === 'group' ? fetchGroupDetail(id) : null,
    ])
    groupTree.value = toPickerNodes(tree, { groupSelectable: true })
    server.value = serverDetail
    group.value = groupDetail
    disabledValues.value = id && kind === 'group'
      ? [id, ...descendantIds(rows.value.filter(row => row.type === 1), id)]
      : []
    dialog.value = kind
  } catch (error) {
    notifyError(error)
  } finally {
    opening.value = false
  }
}

function remove(id: string) {
  const row = rows.value.find(item => item.id === id)
  if (!row) return
  if (row.type === 1) {
    const { servers, groups } = directCounts(rows.value, row.id)
    confirmAction('remoteStr.delGroupConfirm', async () => {
      await delGroup(row.id)
      await refreshRows()
    }, [servers, groups])
  } else {
    confirmDelete(async () => {
      await delRemote(row.id)
      if (row.select) window.location.reload()
      else await refreshRows()
    })
  }
}
</script>

<template>
  <PageFrame title-key="menuStr.remote">
    <!-- 不用 PageFrame 的 loadError 與 toolbar：前者會卸載狀態區，停用結果就不見了；後者排在狀態區前面 -->
    <HaStatusPanel
      ref="haPanel" :status="haStatus" :prev="haPrev" :after-sync="haAfterSync" :load-error="haLoadError"
      @changed="readHa()"
    />
    <Alert v-if="loadError" type="error" show-icon :message="t('spaStr.loadFailed')">
      <template #action>
        <Button size="small" @click="load">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <template v-else>
      <div class="spa-toolbar" style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px">
        <Button type="primary" data-action="add-remote" :disabled="!page" @click="openForm('server')">
          {{ t('remoteStr.add') }}
        </Button>
        <Button v-if="page?.superAdmin" data-action="add-group" @click="openForm('group')">
          {{ t('remoteStr.addGroup') }}
        </Button>
        <Button data-action="cmd" :disabled="!page" @click="cmdOpen = true">{{ t('remoteStr.cmdGroup') }}</Button>
        <Button data-action="asyc" :disabled="!page" @click="asycOpen = true">{{ t('remoteStr.asycSelect') }}</Button>
        <Button v-if="page?.superAdmin" data-action="monitor" @click="monitorOpen = true">{{ t('remoteStr.nginxMonitor') }}</Button>
        <Typography.Text type="secondary">{{ t('remoteStr.tips') }}</Typography.Text>
      </div>
      <PlainTable :columns="columns" :records="records" tree expand-all :loading="!page">
        <template #bodyCell="{ column, record }">
          <template v-if="column.dataIndex === 'descr' && haState(record).haStandby">
            {{ record.descr }} <Tag>{{ t('remoteStr.haStandby') }}</Tag>
          </template>
          <template v-else-if="column.key === 'addr'">
            <template v-if="record.type === 0 && record.id !== 'local'">{{ record.protocol }}://{{ record.ip }}:{{ record.port }}</template>
          </template>
          <template v-else-if="column.key === 'nginx' || column.key === 'status'">
            <Typography.Text v-if="record.states[column.key]" :type="record.states[column.key].tone">
              {{ t(record.states[column.key].key) }}
            </Typography.Text>
          </template>
          <template v-else-if="column.key === 'monitor'">
            <Switch
              v-if="record.type === 0" :aria-label="t('remoteStr.mailNotice')" :data-row-id="record.id"
              :disabled="record.id === 'local' && !page?.superAdmin"
              :checked="record.monitor === 1" :loading="pending.has(record.id)"
              :checked-children="t('commonStr.open')" :un-checked-children="t('commonStr.close')"
              @change="toggleMonitor(record.id, $event === true)"
            />
          </template>
          <template v-else-if="column.key === 'select'">
            <Typography.Text v-if="record.select" type="success">{{ t('remoteStr.yes') }}</Typography.Text>
          </template>
          <div v-else-if="column.key === 'actions'" class="actions">
            <Button v-if="record.actions.change" size="small" :data-row-id="record.id" data-action="change" @click="change(record.id)">
              {{ t('remoteStr.changeTo') }}
            </Button>
            <Button v-if="record.actions.seeConf" size="small" :data-row-id="record.id" data-action="see-conf" @click="seeConf(record.id)">
              {{ t('remoteStr.seeConf') }}
            </Button>
            <Button
              v-if="record.actions.edit" size="small" :data-row-id="record.id" data-action="edit"
              @click="openForm(record.type === 1 ? 'group' : 'server', record.id)"
            >
              {{ t('commonStr.edit') }}
            </Button>
            <Button v-if="record.actions.del" danger size="small" :data-row-id="record.id" data-action="del" @click="remove(record.id)">
              {{ t('commonStr.del') }}
            </Button>
            <Button
              v-if="haState(record).ha" size="small" :data-row-id="record.id" data-action="ha-enable"
              :disabled="haState(record).haDisabled" :aria-label="t('remoteStr.haEnableFor', record.descr || record.ip)"
              @click="openHa(record.id, $event)"
            >
              {{ t('remoteStr.haEnable') }}
            </Button>
          </div>
        </template>
      </PlainTable>
      <ServerFormModal
        :open="dialog === 'server'" :initial="server" :group-tree="groupTree" :super-admin="!!page?.superAdmin"
        @saved="refreshRows" @cancel="dialog = undefined"
      />
      <GroupFormModal
        :open="dialog === 'group'" :initial="group" :group-tree="groupTree" :disabled-values="disabledValues"
        @saved="refreshRows" @cancel="dialog = undefined"
      />
      <CmdModal
        v-if="page" :open="cmdOpen" :start-cmds="page.startCmds" :stop-cmds="page.stopCmds" @close="cmdOpen = false"
      />
      <NginxMonitorModal :open="monitorOpen" @close="monitorOpen = false" />
      <PreviewModal :open="preview !== undefined" :text="preview" @close="preview = undefined" />
    </template>
    <!-- 送出中也可能遇到清單載入失敗，要留著才收得到結果 -->
    <AsycModal :open="asycOpen" @close="asycOpen = false" @done="readHa(true)" />
    <HaEnableModal
      :open="haOpen" :row="haRow" :mail-missing="!!haStatus?.mailMissing" @enabled="onHaEnabled" @close="closeHa"
    />
  </PageFrame>
</template>

<style scoped>
.actions {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
</style>
