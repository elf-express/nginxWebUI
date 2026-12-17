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
  if (switching.value) return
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
  confirmAction('confStr.editModeConfirm', async () => {
    if (!canEnterEdit.value || !target.value) return
    doc.main = target.value.conf
    const byName = new Map(target.value.fileList.map(file => [file.name, file.conf]))
    doc.subs = doc.subs.map(file => ({ ...file, conf: byName.get(file.name) ?? file.conf }))
    editMode.value = true
  })
}

function exitEdit() {
  confirmAction('confStr.exitEditConfirm', async () => {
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
        <Button v-if="!editMode" data-action="edit-mode" :disabled="!canEnterEdit" @click="enterEdit">{{ t('confStr.editMode') }}</Button>
        <Button v-else data-action="exit-edit" @click="exitEdit">{{ t('confStr.exitEdit') }}</Button>
      </template>
      <Button v-if="data" data-action="bak-open" @click="openBackups">{{ t('bakStr.bakFile') }}</Button>
    </template>
    <template v-if="data">
      <label>{{ t('confStr.decompose') }}
        <Switch :checked="decompose" :loading="switching" :aria-label="t('confStr.decompose')" :checked-children="t('commonStr.open')"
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
