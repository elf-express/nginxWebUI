<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Alert, Button, Modal, Switch, message } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { t } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { notifyError } from '../../shared/notify'
import DiffModal from '../../shared/components/DiffModal.vue'
import { confirmAction } from '../../shared/confirm'
import { useCanWrite } from '../../shared/useCanWrite'
import GeneratedPanel from './GeneratedPanel.vue'
import { buildConfJson } from './confJson'
import ResultDialog from './ResultDialog.vue'
import ConnectivityModal from './ConnectivityModal.vue'
import { checkPaths } from './pathCheck'
import RunCmdModal from './RunCmdModal.vue'
import NginxStatusMark from './NginxStatusMark.vue'
import { cmdOptions, pickDefault, type CmdOption, type CmdType } from './runCmd'
import { applyAiDetail } from './aiFix'
import type { ApplyDetail } from '../../shell/ai/types'
import { getLastCmd, nginxStatus, runCmd } from './api'
import { APPLY_EVENT, FIX_EVENT } from '../../shell/ai/bridge'
import { checkDetail, checkLegacy, replaceConf, reloadNginx, testConnectivity } from './api'
import type { ConnResult } from './types'
import BackupDialog from './BackupDialog.vue'
import PathFields from './PathFields.vue'
import TargetPanel from './TargetPanel.vue'
import { fetchPageData, loadConf, loadOrg, saveCmd, setDecompose } from './api'
import { createPathSaver, invalidFields } from './pathSaver'
import type { ConfExt, ConfFile, ConfPageData, ConfPaths } from './types'
import { fetchHaStatus } from '../remote/haApi'

const { canWrite, roleSettled, loadRole } = useCanWrite()
const data = ref<ConfPageData>()
const paths = ref<ConfPaths>({ nginxExe: '', nginxDir: '', nginxPath: '' })
const target = ref<ConfExt | null>(null)
const invalid = ref<(keyof ConfPaths)[]>([])
const doc = reactive<{ main: string; subs: ConfFile[] }>({ main: '', subs: [] })
const editMode = ref(false)
const decompose = ref(false)
const switching = ref(false)
const diffOpen = ref(false)
const open = ref(false)
const loadError = ref(false)
/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
let targetRequest = 0
let generatedRequest = 0
const generatedReady = ref(false)
const targetPath = ref<string>()
const canEnterEdit = computed(() => generatedReady.value && !switching.value && target.value !== null && targetPath.value === paths.value.nginxPath)
// bak/replace uses the stored setting and does not accept a target path.
const savedPath = ref<string>()
const saver = createPathSaver(async sent => {
  savedPath.value = undefined
  return saveCmd(sent)
})
// picked() reloads the target itself, so its save must not trigger a second loadOrg from onResult.
let pickedSave: ConfPaths | undefined
function canRestore() {
  return !!savedPath.value && savedPath.value === paths.value.nginxPath
}
saver.onResult((sent, result) => {
  savedPath.value = result.nginxPath ? sent.nginxPath : undefined
  invalid.value = invalidFields(sent, result).filter(key => paths.value[key] === sent[key])
  // Not awaited: reloadTarget flushes the saver, and this listener runs before the save leaves inFlight.
  if (sent !== pickedSave && result.nginxPath && sent.nginxPath === paths.value.nginxPath && targetPath.value !== sent.nginxPath) void reloadTarget()
})

async function reloadTarget() {
  const request = ++targetRequest
  targetPath.value = undefined
  await saver.flush()
  try {
    const path = paths.value.nginxPath
    const res = await loadOrg(path)
    if (request !== targetRequest) return
    if (res.success && res.obj) {
      target.value = res.obj
      targetPath.value = path
    } else Modal.error({ content: res.msg || t('commonStr.errorInfo') })
  } catch (error) {
    if (request === targetRequest) notifyError(error)
  }
}

async function loadGenerated() {
  const request = ++generatedRequest
  generatedReady.value = false
  await saver.flush()
  try {
    const res = await loadConf()
    if (request !== generatedRequest) return
    if (res.success && res.obj) {
      doc.main = res.obj.conf
      doc.subs = res.obj.fileList
      generatedReady.value = true
    } else Modal.error({ content: res.msg || t('commonStr.errorInfo') })
  } catch (error) {
    if (request === generatedRequest) notifyError(error)
  }
}

async function toggleDecompose() {
  if (editMode.value) {
    message.warning(t('confStr.exitEditConfirm'))
    return
  }
  if (switching.value || busy.value) return
  switching.value = true
  try {
    await saver.flush()
    const next = !decompose.value
    await setDecompose(next)
    decompose.value = next
    await Promise.all([loadGenerated(), reloadTarget()])
  } catch (error) { notifyError(error) }
  finally { switching.value = false }
}

/** 進入編輯模式時的內容 */
let entered = ''
// CodeMirror 會把換行統一成 \n，不算使用者改過
const documentText = () => JSON.stringify([doc.main, ...doc.subs.map(file => file.conf)].map(text => text.replace(/\r\n?/g, '\n')))
const isEdited = () => editMode.value && documentText() !== entered

function enterEdit() {
  if (busy.value) return
  confirmAction('confStr.editModeConfirm', async () => {
    if (busy.value || !canEnterEdit.value || !target.value) return
    doc.main = target.value.conf
    const byName = new Map(target.value.fileList.map(file => [file.name, file.conf]))
    doc.subs = doc.subs.map(file => ({ ...file, conf: byName.get(file.name) ?? file.conf }))
    entered = documentText()
    editMode.value = true
  })
}

function exitEdit() {
  if (busy.value) return
  confirmAction('confStr.exitEditConfirm', async () => {
    if (busy.value) return
    editMode.value = false
    await loadGenerated()
  })
}

async function compare() {
  await saver.flush()
  diffOpen.value = true
}

function buildJson() {
  return buildConfJson(paths.value.nginxPath, doc.main, doc.subs)
}

const busy = ref(false)
const documentReady = computed(() => generatedReady.value && !switching.value)
const result = ref<{ raw: string; title: string; fix?: { json: string; editMode: boolean } }>()
const currentFix = computed(() => {
  const fix = result.value?.fix
  if (fix && documentReady.value && fix.editMode === editMode.value && fix.json === JSON.stringify(buildJson())) return fix
})
const connections = ref<ConnResult[]>()

function valid(need: 'all' | 'path') {
  const key = checkPaths(paths.value, need)
  if (key) message.warning(t(key))
  return !key
}

async function perform(action: () => Promise<void>) {
  if (busy.value || switching.value) return
  busy.value = true
  try {
    await saver.flush()
    await action()
  } catch (error) { notifyError(error) }
  finally { busy.value = false }
}

function showFailure(msg?: string) {
  Modal.error({ content: msg || t('commonStr.errorInfo') })
}

function runCheck() {
  if (!documentReady.value || !valid('all')) return
  return perform(async () => {
    if (!documentReady.value || !valid('all')) return
    const mode = editMode.value
    const json = buildJson()
    const sent = { ...paths.value }
    const title = t('confStr.verifyFile')
    const detail = await checkDetail(sent, json).catch(() => undefined)
    if (detail?.success && typeof detail.obj?.passed === 'boolean') {
      const ready = (window as Window & { __nwuAiFixReady?: boolean }).__nwuAiFixReady === true
      const fix = !detail.obj.passed && !detail.obj.timedOut && ready ? { json: JSON.stringify(json), editMode: mode } : undefined
      result.value = { raw: detail.obj.html, title, fix }
      return
    }
    const response = await checkLegacy(sent, json)
    if (response.success) result.value = { raw: response.obj ?? '', title }
    else showFailure(response.msg)
  })
}

function requestFix() {
  if (currentFix.value) window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: currentFix.value }))
}

async function runReplace() {
  if (!documentReady.value || !valid('path')) return
  if (!isEdited()) return confirmReplace()
  // 直接寫進檔案的內容不會同步到備機，要先知道主備有沒有啟用；讀不到就不開視窗
  const status: { enabled?: boolean } = {}
  await perform(async () => { status.enabled = (await fetchHaStatus()).enabled })
  if (status.enabled === undefined || disposed || !documentReady.value || !valid('path')) return
  confirmReplace(status.enabled && isEdited())
}

function confirmReplace(noSync = false) {
  const snapshot = JSON.stringify(buildJson())
  const mode = editMode.value
  confirmAction('confStr.replaceConfirm', () => perform(async () => {
    if (!documentReady.value || mode !== editMode.value) return
    const json = buildJson()
    if (JSON.stringify(json) !== snapshot) return
    const response = await replaceConf(json)
    if (!response.success) return showFailure(response.msg)
    message.success(response.obj)
    if (editMode.value) {
      editMode.value = false
      await Promise.all([reloadTarget(), loadGenerated()])
    } else await reloadTarget()
  }), undefined, undefined, noSync ? { titleKey: 'confStr.replaceFile', key: 'confStr.replaceNoSync' } : undefined)
}

function runReload() {
  if (!valid('all')) return
  return perform(async () => {
    if (!valid('all')) return
    const response = await reloadNginx(paths.value)
    if (response.success) result.value = { raw: response.obj ?? '', title: t('confStr.reload') }
    else showFailure(response.msg)
  })
}

function runConnectivity() {
  return perform(async () => {
    const response = await testConnectivity()
    if (!response.success) return showFailure(response.msg)
    if (response.obj?.length) connections.value = response.obj
    else message.info(t('confStr.testConnNoTarget'))
  })
}

async function load() {
  // 不等角色：內容先顯示，回應為超管後寫入控制項才出現
  void loadRole()
  loadError.value = false
  outdated.value = null
  try {
    const result = await fetchPageData()
    data.value = result
    const { nginxExe, nginxDir, nginxPath } = result
    savedPath.value = nginxPath
    paths.value = { nginxExe, nginxDir, nginxPath }
    decompose.value = result.decompose
    await Promise.all([loadGenerated(), reloadTarget()])
  } catch (error) {
    if (isMissingEndpoint(error)) outdated.value = await nodeOutdatedMessage()
    loadError.value = true
  }
}

async function picked(key: keyof ConfPaths, sent: ConfPaths) {
  if (key === 'nginxPath') {
    targetRequest++
    target.value = null
  }
  if (key === 'nginxPath') pickedSave = sent
  const result = await saver.saveNow(sent)
  if (pickedSave === sent) pickedSave = undefined
  if (key === 'nginxPath' && Object.hasOwn(result, key) && paths.value[key] === sent[key]) await reloadTarget()
}

async function openBackups() {
  await saver.flush()
  open.value = true
}

const statusRaw = ref('')
const command = ref<{ type: CmdType; options: CmdOption[]; initial: string }>()
const timers = new Set<ReturnType<typeof setTimeout>>()
let disposed = false
let statusRequest = 0
async function refreshStatus() {
  const request = ++statusRequest
  try {
    const raw = await nginxStatus()
    if (request === statusRequest) statusRaw.value = raw ?? ''
  } catch (error) {
    if (request === statusRequest) notifyError(error)
  }
}
function refreshAfterCommand() {
  if (disposed) return
  const timer = setTimeout(() => {
    timers.delete(timer)
    void refreshStatus()
  }, 3000)
  timers.add(timer)
}
function openCommand(type: CmdType) {
  return perform(async () => {
    const response = await getLastCmd(type)
    if (!response.success) return showFailure(response.msg)
    const options = cmdOptions(type, paths.value)
    command.value = { type, options, initial: pickDefault(options, response.obj) }
  })
}
function submitCommand(option: CmdOption) {
  const type = command.value?.type
  if (!type) return
  command.value = undefined
  const execute = () => perform(async () => {
    try {
      const response = await runCmd(option.cmd, type)
      if (response.success) result.value = { raw: response.obj ?? '', title: t('confStr.runCmd') }
      else showFailure(response.msg)
    } finally { refreshAfterCommand() }
  })
  if (type === 'cmdStop') confirmAction('confStr.confirmStop', execute)
  else void execute()
}
const pendingWrittenChanges: ApplyDetail[] = []
watch(() => !busy.value && documentReady.value, ready => {
  if (!ready || !pendingWrittenChanges.length) return
  const changes = pendingWrittenChanges.splice(0)
  const updated = changes.every(change => applyAiDetail(doc, change))
  if (updated) void runCheck()
  else void loadGenerated().then(runCheck)
})
function onApply(event: Event) {
  const detail = (event as CustomEvent<ApplyDetail>).detail
  if (!detail || typeof detail !== 'object') return
  detail.handled = false
  if (!canWrite.value) return
  if (typeof detail.original !== 'string' || typeof detail.replacement !== 'string') return
  if (busy.value || !documentReady.value) {
    if (detail.writtenBack) {
      pendingWrittenChanges.push({ ...detail })
      detail.handled = true
    }
    return
  }
  if (applyAiDetail(doc, detail)) {
    detail.handled = true
    void runCheck()
  } else if (detail.writtenBack) {
    detail.handled = true
    void loadGenerated().then(runCheck)
  } else showFailure(t('aiStr.applyNotFound'))
}
onMounted(() => {
  window.addEventListener(APPLY_EVENT, onApply)
  void load()
  void refreshStatus()
})
onBeforeUnmount(() => {
  disposed = true
  statusRequest++
  window.removeEventListener(APPLY_EVENT, onApply)
  for (const timer of timers) clearTimeout(timer)
  generatedRequest++
  targetRequest++
  saver.dispose()
})
</script>

<template>
  <PageFrame title-key="menuStr.conf" :load-error="loadError" :load-message="outdated" @reload="load">
    <template #toolbar>
      <div v-if="data" class="conf-tools">
        <div class="conf-tool-group" role="group" :aria-label="t('confStr.groupView')">
          <Button data-action="compare" @click="compare">{{ t('confStr.compare') }}</Button>
          <Button v-if="canWrite" data-action="verify" :disabled="busy || !documentReady" @click="runCheck">{{ t('confStr.verifyFile') }}</Button>
          <Button data-action="test-conn" :disabled="busy || switching" @click="runConnectivity">{{ t('confStr.testConn') }}</Button>
        </div>
        <div v-if="canWrite" class="conf-tool-group" role="group" :aria-label="t('confStr.groupEdit')">
          <Button v-if="!editMode" type="primary" data-action="edit-mode" :disabled="busy || !canEnterEdit" @click="enterEdit">{{ t('confStr.editMode') }}</Button>
          <Button v-else type="primary" data-action="exit-edit" :disabled="busy" @click="exitEdit">{{ t('confStr.exitEdit') }}</Button>
        </div>
        <div v-if="canWrite" class="conf-tool-group" role="group" :aria-label="t('confStr.groupService')">
          <Button data-action="start" :disabled="busy || switching" @click="openCommand('cmdStart')">{{ t('confStr.start') }}</Button>
          <Button data-action="reload" :disabled="busy || switching" @click="runReload">{{ t('confStr.reload') }}</Button>
          <Button danger data-action="stop" :disabled="busy || switching" @click="openCommand('cmdStop')">{{ t('confStr.stop') }}</Button>
        </div>
        <div class="conf-tool-group" role="group" :aria-label="t('confStr.groupFile')">
          <Button v-if="canWrite" danger data-action="replace" :disabled="busy || !documentReady" @click="runReplace">{{ t('confStr.replaceFile') }}</Button>
          <Button data-action="bak-open" @click="openBackups">{{ t('bakStr.bakFile') }}</Button>
        </div>
        <NginxStatusMark :raw="statusRaw" />
      </div>
    </template>
    <template v-if="data">
      <Alert v-if="roleSettled && !canWrite" type="info" show-icon class="conf-readonly" :message="t('spaStr.readOnlyConf')" />
      <RunCmdModal v-if="command" open v-bind="command" @close="command = undefined" @submit="submitCommand" />
      <label>{{ t('confStr.decompose') }}
        <Switch :checked="decompose" :loading="switching" :disabled="busy || !canWrite" :aria-label="t('confStr.decompose')" :checked-children="t('commonStr.open')"
          :un-checked-children="t('commonStr.close')" @change="toggleDecompose" />
      </label>
      <Alert v-if="editMode" class="edit-mode-banner" type="warning" :message="t('confStr.editModeActive')" />
      <PathFields v-model="paths" :show="['nginxExe', 'nginxDir', 'nginxPath']" :invalid="invalid" :can-write="canWrite" :before-pick="saver.flush" @input="saver.schedule" @picked="picked" />
      <div class="conf-columns">
        <div>
          <GeneratedPanel v-if="generatedReady && !switching" v-model:main="doc.main" v-model:subs="doc.subs"
            :tmp="data.tmp" :decompose="decompose" :edit-mode="editMode" />
        </div>
        <div class="target-column">
          <TargetPanel :ext="target" :path="paths.nginxPath" :decompose="decompose" />
        </div>
      </div>
      <DiffModal :open="diffOpen" :title="t('confStr.compare')" :before="target?.conf ?? ''" :after="doc.main" :base-text-name="t('confStr.target')"
        :new-text-name="t('confStr.build')" side-by-side @close="diffOpen = false" />
      <ResultDialog v-if="result" open :title="result.title" :raw="result.raw" :show-ai-fix="!!currentFix" @close="result = undefined" @ai-fix="requestFix" />
      <ConnectivityModal v-if="connections" open :results="connections" @close="connections = undefined" />
      <BackupDialog :open="open" :can-write="canWrite" :before-action="saver.flush" :can-restore="canRestore" @close="open = false" @restored="reloadTarget" />
    </template>
  </PageFrame>
</template>

<style scoped>
.conf-tools { display: flex; flex: 1; flex-wrap: wrap; gap: 8px 16px; }
.conf-tool-group { display: flex; flex-wrap: wrap; gap: 8px; }
@media (max-width: 619px) {
  .conf-tool-group { flex-basis: 100%; }
}
.conf-readonly { margin-bottom: 12px; }
.conf-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.conf-columns :deep(.panel-title) {
  margin: 0; height: 36px; line-height: 36px; font-size: 12.5px; font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 只套主檔；子檔維持 CodeMirror 預設的 300px。含邊框計高，編輯模式 2px 邊框時兩側仍等高 */
.conf-columns :deep(.main-editor .CodeMirror) {
  box-sizing: border-box; height: 420px; min-height: 360px; font-size: 12px; line-height: 20px;
}
/* CodeMirror 量到寬度後加 1px 寫回 inline style，實際為 42px；行號更長時仍會自動加寬 */
.conf-columns :deep(.main-editor .CodeMirror-linenumbers) { width: 41px; }
@media (max-width: 767px) {
  .conf-columns { grid-template-columns: minmax(0, 1fr); }
}
</style>
