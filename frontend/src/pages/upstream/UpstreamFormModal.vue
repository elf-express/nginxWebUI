<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button, Input, Select, Space, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import type { BlockEditorOptions } from '../../shared/components/BlockEditorModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fromParamJson, toParamJson, type ParamRow } from '../../shared/params'
import { blockPreview, fetchDetail, saveLegacy } from './api'
import BatchServerModal from './BatchServerModal.vue'
import ExtParamModal from './ExtParamModal.vue'
import ServerRowsEditor from './ServerRowsEditor.vue'
import { formProxyType, serverFormOf, TACTICS, toServerJson, validateUpstreamForm, type ServerForm } from './servers'

const props = defineProps<{ open: boolean; mode: 'add' | 'edit' | 'clone'; id?: string }>()
const emit = defineEmits<{ saved: []; close: []; convert: [options: BlockEditorOptions] }>()

const editId = ref('')
const name = ref('')
// undefined：資料庫裡的類型無效，要使用者重選才能存
const proxyType = ref<0 | 1 | undefined>(0)
const tactics = ref('')
const rows = ref<ServerForm[]>([])
const params = ref<ParamRow[]>([])
const canConvert = ref(false)
const submitting = ref(false)
const converting = ref(false)
const batchOpen = ref(false)
const extOpen = ref(false)

function reset() {
  editId.value = ''
  name.value = ''
  proxyType.value = 0
  tactics.value = ''
  rows.value = []
  params.value = []
  canConvert.value = false
  batchOpen.value = false
  extOpen.value = false
}

// 每次開啟都先重設為空白，再依模式帶入；舊請求的回應不寫入
watch(() => [props.open, props.mode, props.id] as const, async ([open, mode, id], _, onCleanup) => {
  reset()
  if (!open || mode === 'add' || !id) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const data = await fetchDetail(id)
    if (!active) return
    editId.value = mode === 'edit' ? data.upstream.id : ''
    name.value = data.upstream.name ?? ''
    proxyType.value = formProxyType(data.upstream.proxyType)
    tactics.value = data.upstream.tactics ?? ''
    rows.value = data.upstreamServerList.map(serverFormOf)
    params.value = fromParamJson(data.paramJson)
    canConvert.value = mode === 'edit'
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })

const proxyOptions = [{ value: 0, label: 'http/https' }, { value: 1, label: 'TCP/UDP' }]
const tacticsOptions = computed(() => TACTICS.map(([value, key]) => ({ value, label: t(key) })))

function addRow() {
  rows.value = [...rows.value, serverFormOf({ server: '', port: null, weight: null, failTimeout: null, maxFails: null, maxConns: null, status: 'none', param: null, monitorStatus: 0, enable: 1 })]
}

function appendBatch(added: ServerForm[]) {
  rows.value = [...rows.value, ...added]
  batchOpen.value = false
}

async function convert() {
  if (converting.value) return
  converting.value = true
  try {
    const draft = await blockPreview(editId.value)
    emit('convert', {
      kind: 'upstream',
      id: editId.value,
      header: draft.header,
      body: draft.body,
      context: proxyType.value === 1 ? 'stream-upstream' : 'http-upstream',
      convertLegacy: true,
    })
    emit('close')
  } catch (error) {
    notifyError(error)
  } finally {
    converting.value = false
  }
}

async function submit() {
  if (submitting.value) return
  if (proxyType.value === undefined) {
    message.warning(t('upstreamStr.invalidProxyType'))
    return
  }
  const key = validateUpstreamForm(name.value, rows.value)
  if (key) {
    message.warning(t(key))
    return
  }
  submitting.value = true
  try {
    await saveLegacy(
      { id: editId.value, name: name.value, proxyType: proxyType.value, tactics: tactics.value },
      toParamJson(params.value, true),
      toServerJson(rows.value),
    )
    emit('saved')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <FormModal
    :open="open"
    :title="t(mode === 'edit' ? 'commonStr.edit' : 'upstreamStr.add')"
    :width="1000"
    :submitting="submitting"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Button v-if="canConvert" id="convertBlock" class="convert-button" :loading="converting" :disabled="proxyType === undefined" @click="convert">{{ t('blockEditorStr.convert') }}</Button>
    <div class="upstream-form">
      <label for="upstream-proxy-type">{{ t('upstreamStr.proxyType') }}</label>
      <Select id="upstream-proxy-type" v-model:value="proxyType" :options="proxyOptions" class="field" />

      <label for="name">{{ t('commonStr.name') }}<span class="required">*</span></label>
      <Input id="name" v-model:value="name" autocomplete="off" class="field" />

      <template v-if="proxyType === 0">
        <label id="upstream-tactics-row" for="upstream-tactics">{{ t('upstreamStr.loadTactics') }}</label>
        <div>
          <Select id="upstream-tactics" v-model:value="tactics" :options="tacticsOptions" class="field" />
          <div class="form-tip">{{ t('upstreamStr.proxyTips') }}</div>
        </div>
      </template>
    </div>
    <Space class="upstream-toolbar">
      <Button @click="addRow">{{ t('upstreamStr.addServer') }}</Button>
      <Button @click="batchOpen = true">{{ t('upstreamStr.addServerBatch') }}</Button>
      <Button @click="extOpen = true">{{ t('upstreamStr.extParam') }}</Button>
    </Space>
    <ServerRowsEditor v-model="rows" />
    <BatchServerModal :open="batchOpen" @confirm="appendBatch" @close="batchOpen = false" />
    <ExtParamModal v-model="params" :open="extOpen" @close="extOpen = false" />
  </FormModal>
</template>

<style scoped>
.convert-button { margin-bottom: 12px; }
.upstream-form {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 12px 16px;
  margin-bottom: 12px;
}
.upstream-form > label { line-height: 32px; text-align: right; }
.field { width: 100%; }
.required { color: #C73E3E; }
.form-tip { margin-top: 4px; font-size: 12px; color: #52514E; }
.upstream-toolbar { margin-bottom: 8px; }
</style>
