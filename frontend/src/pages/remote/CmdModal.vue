<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button, Input, Modal, Select, SelectOptGroup, SelectOption, message } from 'ant-design-vue'
import TreePicker from '../../shared/components/TreePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { collectServers, keepTickOrder, toPickerNodes, type PickerNode } from '../../shared/tree'
import { fetchCmdTree, runCmd } from './opsApi'
import CmdResultModal from './CmdResultModal.vue'

const props = defineProps<{ open: boolean; startCmds: string[]; stopCmds: string[] }>()
const emit = defineEmits<{ close: [] }>()
const tree = ref<PickerNode[]>()
// selected keeps tick order for running; checked is the same servers in tree order for the tags.
const selected = ref<string[]>([])
const checked = computed(() => collectServers(selected.value, tree.value ?? []))
const cmd = ref('check')
const interval = ref('1')
const busy = ref(false)
const result = ref<string>()
let generation = 0

watch(() => props.open, async open => {
  const current = ++generation
  result.value = undefined
  if (!open) return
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

function cancel() {
  // Escape can reach the parent during the result dialog's opening animation.
  if (result.value !== undefined) result.value = undefined
  else emit('close')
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
      const output = await runCmd(servers, action, seconds)
      if (current === generation) result.value = output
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
  <Modal :open="open" :title="t('remoteStr.cmdOver')" :width="700" @cancel="cancel">
    <div v-if="tree" class="cmd-fields">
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
      <Button type="primary" :disabled="!tree || busy" :loading="busy" @click="submit">{{ t('remoteStr.execute') }}</Button>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
  <CmdResultModal :open="result !== undefined" :text="result ?? ''" @close="result = undefined" />
</template>

<style scoped>
.cmd-fields { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
</style>
