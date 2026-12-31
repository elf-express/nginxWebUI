<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Alert, Button, Checkbox, CheckboxGroup, Modal, message } from 'ant-design-vue'
import TreePicker from '../../shared/components/TreePicker.vue'
import { confirmAction } from '../../shared/confirm'
import { decodeEntities } from '../../shared/htmlEntities'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { collectServers, toPickerNodes, type TreeNode } from '../../shared/tree'
import { ASYC_DATA, ASYC_DATA_LABEL, fetchCmdTree, runAsyc, type AsycData, type AsycResult } from './opsApi'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; done: [] }>()
const tree = ref<TreeNode[]>()
const sources = computed(() => toPickerNodes(tree.value ?? [], { groupSelectable: false }))
const targets = computed(() => toPickerNodes(tree.value ?? [], { groupSelectable: true }))
const from = ref<string>()
const to = ref<string[]>([])
const data = ref<AsycData[]>([])
const options = ASYC_DATA.map(value => ({ value, label: t(ASYC_DATA_LABEL[value]) }))
const all = computed(() => data.value.length === ASYC_DATA.length)
const busy = ref(false)
const error = ref<Extract<AsycResult, { ok: false }>>()

watch(() => props.open, async (open, _, onCleanup) => {
  if (!open) return
  let stale = false
  onCleanup(() => { stale = true })
  tree.value = undefined
  error.value = undefined
  try {
    const nodes = await fetchCmdTree()
    if (stale) return
    tree.value = nodes
    if (from.value && !collectServers([from.value], sources.value).includes(from.value)) from.value = undefined
    to.value = collectServers(to.value, targets.value)
  } catch (e) {
    if (stale) return
    notifyError(e)
    emit('close')
  }
}, { immediate: true })

function submit() {
  if (busy.value || !tree.value) return
  const source = from.value
  const servers = collectServers(to.value, targets.value)
  const selected = [...data.value]
  if (!source || !servers.length) return message.warning(t('remoteStr.noChoice'))
  if (!selected.length) return message.warning(t('remoteStr.noData'))
  if (servers.includes(source)) return message.warning(t('remoteStr.asycSameServer'))

  const names = selected.map(key => t(ASYC_DATA_LABEL[key])).join(', ')
  confirmAction('remoteStr.asycConfirm', async () => {
    if (busy.value) return
    busy.value = true
    error.value = undefined
    try {
      const result = await runAsyc(source, servers, selected)
      if (result.ok) message.success(t('remoteStr.asycSuccess'))
      else error.value = result
    } catch (e) {
      notifyError(e)
    } finally {
      busy.value = false
      // 失敗也要通知：可能已有部分節點同步完
      emit('done')
    }
  }, [names, servers.length])
}
</script>

<template>
  <Modal :open="open" :title="t('remoteStr.asycSelect')" :width="600" @cancel="emit('close')">
    <div v-if="tree" class="sync-fields">
      <label for="asyc-from">{{ t('remoteStr.serverFrom') }}</label>
      <TreePicker id="asyc-from" :tree-data="sources" :value="from" @update:value="v => from = typeof v === 'string' ? v : undefined" />
      <label for="asyc-to">{{ t('remoteStr.serverSelect') }}</label>
      <TreePicker id="asyc-to" multiple :tree-data="targets" :value="to" @update:value="v => to = Array.isArray(v) ? v : [v]" />
      <span id="asyc-data-label">{{ t('remoteStr.asycData') }}</span>
      <CheckboxGroup v-model:value="data" aria-labelledby="asyc-data-label" :options="options" />
      <Alert v-if="error" type="error" :message="decodeEntities(error.msg)">
        <template #description>
          <ul v-if="error.failed.length">
            <li v-for="node in error.failed" :key="node.id">{{ node.ip }}:{{ node.port }} {{ node.descr }}</li>
          </ul>
        </template>
      </Alert>
    </div>
    <template #footer>
      <Checkbox :checked="all" :indeterminate="!!data.length && !all" @change="data = all ? [] : [...ASYC_DATA]">
        {{ t('remoteStr.selectAll') }}
      </Checkbox>
      <Button type="primary" :disabled="!tree || busy" :loading="busy" @click="submit">{{ t('remoteStr.asyc') }}</Button>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.sync-fields { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
</style>
