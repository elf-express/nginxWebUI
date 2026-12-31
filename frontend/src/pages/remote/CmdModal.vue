<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Input, Modal, Select, SelectOptGroup, SelectOption, message } from 'ant-design-vue'
import CommandOutput from '../../shared/components/CommandOutput.vue'
import TreePicker from '../../shared/components/TreePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { collectServers, keepTickOrder, toPickerNodes, type PickerNode } from '../../shared/tree'
import { fetchCmdTree, runCmd } from './opsApi'
import type { CmdOutcome } from './cmdOutcome'

const props = defineProps<{ open: boolean; startCmds: string[]; stopCmds: string[] }>()
const emit = defineEmits<{ close: [] }>()
const tree = ref<PickerNode[]>()
// selected keeps tick order for running; checked is the same servers in tree order for the tags.
const selected = ref<string[]>([])
const checked = computed(() => collectServers(selected.value, tree.value ?? []))
const cmd = ref('check')
const interval = ref('1')
const busy = ref(false)
const outcome = ref<CmdOutcome>()
const title = ref<HTMLElement>()
let generation = 0

watch(() => props.open, async open => {
  const current = ++generation
  // 關閉時保留結果，避免關閉動畫中閃回步驟 1
  if (!open) return
  outcome.value = undefined
  tree.value = undefined
  selected.value = []
  cmd.value = 'check'
  interval.value = '1'
  try {
    const nodes = await fetchCmdTree()
    if (current === generation) tree.value = toPickerNodes(nodes, { groupSelectable: true })
  } catch (e) {
    if (current !== generation) return
    notifyError(e)
    emit('close')
  }
}, { immediate: true })

// 原本聚焦的按鈕換步驟後會消失，焦點移到標題才留在對話框內
async function focusTitle() {
  await nextTick()
  title.value?.focus()
}

function runAgain() {
  outcome.value = undefined
  void focusTitle()
}

function resultSentence(value: CmdOutcome): string {
  if (value.kind === 'received') return t('remoteStr.resultReceived')
  const key = value.kind === 'rejected' ? 'remoteStr.resultRejected' : 'remoteStr.resultUnknown'
  return value.msg ? t(key, value.msg) : t(key + 'Plain')
}

function submit() {
  if (busy.value || !tree.value) return
  const servers = selected.value.filter(id => checked.value.includes(id))
  if (!servers.length) return message.warning(t('remoteStr.noSelect'))
  const action = cmd.value
  const seconds = action === 'reload' ? interval.value.trim() : undefined
  if (seconds !== undefined && (!/^[0-9]+$/.test(seconds) || Number(seconds) > 60)) {
    return message.warning(t('remoteStr.intervalRange'))
  }
  const current = generation
  async function run() {
    if (busy.value || current !== generation) return
    busy.value = true
    try {
      const next = await runCmd(servers, action, seconds)
      if (current !== generation) return
      outcome.value = next
      await focusTitle()
    } catch (e) {
      notifyError(e)
    } finally {
      busy.value = false
    }
  }
  void run()
}
</script>

<template>
  <Modal :open="open" :width="700" @cancel="emit('close')">
    <template #title>
      <span ref="title" tabindex="-1">{{ t(outcome ? 'remoteStr.cmdResult' : 'remoteStr.cmdOver') }}</span>
    </template>
    <template v-if="outcome">
      <Alert
        class="cmd-result" show-icon :message="resultSentence(outcome)"
        :type="outcome.kind === 'received' ? 'info' : 'error'" :role="outcome.kind === 'received' ? 'status' : 'alert'"
      />
      <CommandOutput v-if="outcome.kind === 'received'" :text="outcome.text" />
    </template>
    <div v-else-if="tree" class="cmd-fields">
      <label for="cmd-servers">{{ t('remoteStr.server') }}</label>
      <TreePicker id="cmd-servers" multiple :tree-data="tree" :value="checked" @update:value="v => selected = keepTickOrder(selected, Array.isArray(v) ? v : [v])" />
      <label for="cmd-select">{{ t('remoteStr.cmd') }}</label>
      <Select id="cmd-select" v-model:value="cmd" :virtual="false">
        <SelectOption v-for="value in ['check', 'replace', 'reload']" :key="value" :value="value">
          {{ t('remoteStr.' + value) }}
        </SelectOption>
        <SelectOptGroup :label="t('remoteStr.nginxStart')">
          <SelectOption v-for="c in startCmds" :key="'startNginx ' + c" :value="'startNginx ' + c">{{ c }}</SelectOption>
        </SelectOptGroup>
        <SelectOptGroup :label="t('remoteStr.nginxStop')">
          <SelectOption v-for="c in stopCmds" :key="'stopNginx ' + c" :value="'stopNginx ' + c">{{ c }}</SelectOption>
        </SelectOptGroup>
      </Select>
      <template v-if="cmd === 'reload'">
        <label for="cmd-interval">{{ t('remoteStr.interval') }}</label>
        <Input id="cmd-interval" v-model:value="interval" inputmode="numeric" />
      </template>
    </div>
    <template #footer>
      <template v-if="outcome">
        <Button type="primary" @click="runAgain">{{ t('remoteStr.runAgain') }}</Button>
        <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
      </template>
      <template v-else>
        <Button type="primary" :disabled="!tree || busy" :loading="busy" @click="submit">{{ t('remoteStr.execute') }}</Button>
        <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.cmd-fields { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
.cmd-result { margin-bottom: 12px; }
</style>
