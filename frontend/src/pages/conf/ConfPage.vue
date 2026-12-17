<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Alert, Button, Modal, Switch, message } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { legacyUrl } from '../../shared/bootstrap'
import { t } from '../../shared/i18n'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { notifyError } from '../../shared/notify'
import DiffModal from '../../shared/components/DiffModal.vue'
import { confirmAction } from '../../shared/confirm'
import GeneratedPanel from './GeneratedPanel.vue'
import { buildConfJson } from './confJson'
import ResultDialog from './ResultDialog.vue'
import ConnectivityModal from './ConnectivityModal.vue'
import { checkPaths } from './pathCheck'
import { FIX_EVENT } from '../../shell/ai/bridge'
import { checkDetail, checkLegacy, replaceConf, reloadNginx, testConnectivity } from './api'
import type { ConnResult } from './types'
import BackupDialog from './BackupDialog.vue'
import PathFields from './PathFields.vue'
import TargetPanel from './TargetPanel.vue'
import { fetchPageData, loadConf, loadOrg, saveCmd, setDecompose } from './api'
import { createPathSaver, invalidFields } from './pathSaver'
import type { ConfExt, ConfFile, ConfPageData, ConfPaths } from './types'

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
function canRestore() {
  return !!savedPath.value && savedPath.value === paths.value.nginxPath
}
saver.onResult((sent, result) => {
  savedPath.value = result.nginxPath ? sent.nginxPath : undefined
  invalid.value = invalidFields(sent, result).filter(key => paths.value[key] === sent[key])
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

function enterEdit() {
  if (busy.value) return
  confirmAction('confStr.editModeConfirm', async () => {
    if (busy.value || !canEnterEdit.value || !target.value) return
    doc.main = target.value.conf
    const byName = new Map(target.value.fileList.map(file => [file.name, file.conf]))
    doc.subs = doc.subs.map(file => ({ ...file, conf: byName.get(file.name) ?? file.conf }))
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

function runReplace() {
  if (!documentReady.value || !valid('path')) return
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
  }))
}

function runReload() {
  if (!valid('all')) return
  return perform(async () => {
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
  loadError.value = false
  try {
    const result = await fetchPageData()
    data.value = result
    const { nginxExe, nginxDir, nginxPath } = result
    savedPath.value = nginxPath
    paths.value = { nginxExe, nginxDir, nginxPath }
    decompose.value = result.decompose
    await Promise.all([loadGenerated(), reloadTarget()])
  } catch (error) {
    if (isMissingEndpoint(error)) window.location.replace(legacyUrl(window.location))
    else loadError.value = true
  }
}

async function picked(key: keyof ConfPaths, sent: ConfPaths) {
  if (key === 'nginxPath') {
    targetRequest++
    target.value = null
  }
  const result = await saver.saveNow(sent)
  if (key === 'nginxPath' && Object.hasOwn(result, key) && paths.value[key] === sent[key]) await reloadTarget()
}

async function openBackups() {
  await saver.flush()
  open.value = true
}

onMounted(load)
onBeforeUnmount(() => {
  generatedRequest++
  targetRequest++
  saver.dispose()
})
</script>

<template>
  <PageFrame title-key="menuStr.conf" :load-error="loadError" @reload="load">
    <template #toolbar>
      <template v-if="data">
        <Button data-action="compare" @click="compare">{{ t('confStr.compare') }}</Button>
        <Button data-action="verify" :disabled="busy || !documentReady" @click="runCheck">{{ t('confStr.verifyFile') }}</Button>
        <Button data-action="replace" :disabled="busy || !documentReady" @click="runReplace">{{ t('confStr.replaceFile') }}</Button>
        <Button data-action="reload" :disabled="busy || switching" @click="runReload">{{ t('confStr.reload') }}</Button>
        <Button data-action="test-conn" :disabled="busy || switching" @click="runConnectivity">{{ t('confStr.testConn') }}</Button>
        <Button v-if="!editMode" data-action="edit-mode" :disabled="busy || !canEnterEdit" @click="enterEdit">{{ t('confStr.editMode') }}</Button>
        <Button v-else data-action="exit-edit" :disabled="busy" @click="exitEdit">{{ t('confStr.exitEdit') }}</Button>
      </template>
      <Button v-if="data" data-action="bak-open" @click="openBackups">{{ t('bakStr.bakFile') }}</Button>
    </template>
    <template v-if="data">
      <label>{{ t('confStr.decompose') }}
        <Switch :checked="decompose" :loading="switching" :disabled="busy" :aria-label="t('confStr.decompose')" :checked-children="t('commonStr.open')"
          :un-checked-children="t('commonStr.close')" @change="toggleDecompose" />
      </label>
      <Alert v-if="editMode" class="edit-mode-banner" type="warning" :message="t('confStr.editModeActive')" />
      <PathFields v-model="paths" :show="['nginxExe', 'nginxDir']" :invalid="invalid" :before-pick="saver.flush" @input="saver.schedule" @picked="picked" />
      <div class="conf-columns">
        <div>
          <GeneratedPanel v-if="generatedReady && !switching" v-model:main="doc.main" v-model:subs="doc.subs"
            :tmp="data.tmp" :decompose="decompose" :edit-mode="editMode" />
        </div>
        <div class="target-column">
          <PathFields v-model="paths" :show="['nginxPath']" :invalid="invalid" :before-pick="saver.flush" @input="saver.schedule" @picked="picked" />
          <TargetPanel :ext="target" :decompose="decompose" />
        </div>
      </div>
      <DiffModal :open="diffOpen" :before="target?.conf ?? ''" :after="doc.main" :base-text-name="t('confStr.target')"
        :new-text-name="t('confStr.build')" side-by-side @close="diffOpen = false" />
      <ResultDialog v-if="result" open :title="result.title" :raw="result.raw" :show-ai-fix="!!currentFix" @close="result = undefined" @ai-fix="requestFix" />
      <ConnectivityModal v-if="connections" open :results="connections" @close="connections = undefined" />
      <BackupDialog :open="open" :before-action="saver.flush" :can-restore="canRestore" @close="open = false" @restored="reloadTarget" />
    </template>
  </PageFrame>
</template>

<style scoped>
.conf-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 767px) {
  .conf-columns { grid-template-columns: minmax(0, 1fr); }
}
</style>
