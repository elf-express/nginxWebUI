<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Button, Modal } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { legacyUrl } from '../../shared/bootstrap'
import { t } from '../../shared/i18n'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { notifyError } from '../../shared/notify'
import BackupDialog from './BackupDialog.vue'
import PathFields from './PathFields.vue'
import TargetPanel from './TargetPanel.vue'
import { fetchPageData, loadOrg, saveCmd } from './api'
import { createPathSaver, invalidFields } from './pathSaver'
import type { ConfExt, ConfPageData, ConfPaths } from './types'

const data = ref<ConfPageData>()
const paths = ref<ConfPaths>({ nginxExe: '', nginxDir: '', nginxPath: '' })
const target = ref<ConfExt | null>(null)
const invalid = ref<(keyof ConfPaths)[]>([])
const open = ref(false)
const loadError = ref(false)
let targetRequest = 0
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
  await saver.flush()
  try {
    const res = await loadOrg(paths.value.nginxPath)
    if (request !== targetRequest) return
    if (res.success && res.obj) target.value = res.obj
    else Modal.error({ content: res.msg || t('commonStr.errorInfo') })
  } catch (error) {
    if (request === targetRequest) notifyError(error)
  }
}

async function load() {
  loadError.value = false
  try {
    const result = await fetchPageData()
    data.value = result
    const { nginxExe, nginxDir, nginxPath } = result
    savedPath.value = nginxPath
    paths.value = { nginxExe, nginxDir, nginxPath }
    await reloadTarget()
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
  targetRequest++
  saver.dispose()
})
</script>

<template>
  <PageFrame title-key="menuStr.conf" :load-error="loadError" @reload="load">
    <template #toolbar>
      <Button v-if="data" data-action="bak-open" @click="openBackups">{{ t('bakStr.bakFile') }}</Button>
    </template>
    <template v-if="data">
      <PathFields v-model="paths" :show="['nginxExe', 'nginxDir']" :invalid="invalid" :before-pick="saver.flush" @input="saver.schedule" @picked="picked" />
      <div class="target-column">
        <PathFields v-model="paths" :show="['nginxPath']" :invalid="invalid" :before-pick="saver.flush" @input="saver.schedule" @picked="picked" />
        <TargetPanel :ext="target" :decompose="data.decompose" />
      </div>
      <BackupDialog :open="open" :before-action="saver.flush" :can-restore="canRestore" @close="open = false" @restored="reloadTarget" />
    </template>
  </PageFrame>
</template>

<style scoped>
.target-column { margin-inline-start: auto; width: calc(50% - 6px); }
@media (max-width: 767px) {
  .target-column { width: 100%; }
}
</style>
