<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Checkbox, Input, Select, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchDetail, saveServer } from './api'
import { formFromDetail, newServerForm, toServerJson, validateServerForm } from './form'
import LocationRowsEditor from './LocationRowsEditor.vue'
import { rowFromDetail, toLocationJson, validateLocations, type LocationRow } from './locationRows'
import ParamDialog from './ParamDialog.vue'
import SslSection from './SslSection.vue'
import type { ServerOptions } from './types'

const props = defineProps<{
  open: boolean
  mode: 'add' | 'edit' | 'clone'
  id?: string
  options: ServerOptions
}>()
const emit = defineEmits<{ saved: []; close: [] }>()
const form = ref(newServerForm(props.options))
const ready = ref(false)
const submitting = ref(false)
const uploading = ref(false)
const paramsOpen = ref(false)
const locations = ref<LocationRow[]>([])
const proxyTypes = ['http/https', 'TCP', 'UDP'].map((label, value) => ({ label, value }))
const flags = [
  { key: 'def', label: 'default_server' },
  { key: 'proxyProtocol', label: 'proxy protocol' },
  { key: 'ipv6', label: t('serverStr.ipv6') },
] as const

watch([() => props.open, () => props.mode, () => props.id], async ([open, mode, id], _, cleanup) => {
  form.value = newServerForm(props.options)
  locations.value = []
  paramsOpen.value = uploading.value = submitting.value = false
  ready.value = open && mode === 'add'
  if (!open || mode === 'add') return
  if (!id) return emit('close')
  let active = true
  cleanup(() => { active = false })
  try {
    const detail = await fetchDetail(id)
    if (!active) return
    form.value = formFromDetail(detail, mode)
    locations.value = (detail.locationList ?? []).map(rowFromDetail)
    if (mode === 'clone') for (const row of locations.value) delete row.id
    ready.value = true
  } catch (error) {
    if (active) {
      notifyError(error)
      emit('close')
    }
  }
}, { immediate: true })

async function submit() {
  if (!ready.value || submitting.value || uploading.value) return
  const current = form.value
  const warning = validateServerForm(current)
    ?? validateLocations(locations.value, props.options.upstreamList, current.proxyType === 0)
  if (warning) {
    message.warning(t(warning))
    return
  }
  submitting.value = true
  try {
    await saveServer(toServerJson(current), current.paramJson, toLocationJson(locations.value))
    if (current === form.value) emit('saved')
  } catch (error) {
    if (current === form.value) notifyError(error)
  } finally {
    if (current === form.value) submitting.value = false
  }
}
</script>

<template>
  <FormModal
    :open="ready" :title="t(mode === 'add' ? 'serverStr.add' : 'serverStr.edit')" :width="1000"
    :submitting="submitting || uploading" @submit="submit" @cancel="!submitting && !uploading && emit('close')"
  >
    <div v-if="ready" data-dialog="server-form" :inert="submitting || undefined">
      <div class="server-field">
        <label for="server-proxyType">{{ t('serverStr.transpondType') }}</label>
        <Select id="server-proxyType" v-model:value="form.proxyType" :options="proxyTypes" :aria-label="t('serverStr.transpondType')" />
      </div>
      <div class="server-field">
        <label for="server-ip">{{ t('serverStr.listen') }}</label>
        <Input id="server-ip" v-model:value="form.ip" :placeholder="t('serverStr.ipDefault')" :aria-label="t('serverStr.listen') + ' IP'" />
        <Input id="server-port" v-model:value="form.port" :placeholder="t('serverStr.port')" :aria-label="t('serverStr.port')" />
      </div>
      <div class="server-field">
        <Checkbox
          v-for="flag in flags" :id="'server-' + flag.key" :key="flag.key"
          :checked="form[flag.key] === 1" @update:checked="form[flag.key] = $event === true ? 1 : 0"
        >{{ flag.label }}</Checkbox>
      </div>
      <template v-if="form.proxyType === 0">
        <div class="server-field">
          <label for="server-serverName">{{ t('serverStr.serverName') }}</label>
          <Input id="server-serverName" v-model:value="form.serverName" :placeholder="t('serverStr.example') + ': www.baidu.com'" />
        </div>
        <div class="server-field">
          <label for="server-passwordId">{{ t('serverStr.pass') }}</label>
          <Select
            id="server-passwordId" v-model:value="form.passwordId" :aria-label="t('serverStr.pass')"
            :options="[{ value: '', label: '--' + t('serverStr.noPass') + '--' }, ...options.passwordList.map(p => ({ value: p.id, label: p.name }))]"
          />
        </div>
      </template>
      <div v-else class="server-field">
        <label for="server-proxyUpstreamId">{{ t('serverStr.toUpstream') }}</label>
        <Select
          id="server-proxyUpstreamId" v-model:value="form.proxyUpstreamId" :aria-label="t('serverStr.toUpstream')"
          :options="options.upstreamTcpList.length ? options.upstreamTcpList.map(u => ({ value: u.id, label: u.name })) : [{ value: '', label: t('serverStr.noUpstream') }]"
        />
      </div>
      <div class="server-field">
        <label for="server-ssl">{{ t('serverStr.ssl') }}</label>
        <Select
          id="server-ssl" v-model:value="form.ssl" :aria-label="t('serverStr.ssl')" :disabled="uploading"
          :options="[{ value: 0, label: t('commonStr.no') }, { value: 1, label: t('commonStr.yes') }]"
        />
      </div>
      <SslSection v-model:form="form" :cert-list="options.certList" @uploading="uploading = $event" />
      <LocationRowsEditor v-if="form.proxyType === 0" v-model="locations" :upstream-list="options.upstreamList">
        <Button data-action="server-params" @click="paramsOpen = true">{{ t('serverStr.serverParm') }}</Button>
      </LocationRowsEditor>
      <Button v-else data-action="server-params" @click="paramsOpen = true">{{ t('serverStr.serverParm') }}</Button>
      <ParamDialog v-model:param-json="form.paramJson" :open="paramsOpen" @close="paramsOpen = false" />
    </div>
  </FormModal>
</template>

<style scoped>
[data-dialog="server-form"] :deep(.server-field) {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; overflow-wrap: anywhere;
}
[data-dialog="server-form"] :deep(.server-field > :is(label[for], span:first-child)) { width: 165px; }
[data-dialog="server-form"] :deep(.server-field > :is(.ant-input, .ant-select)) { flex: 1 1 150px; min-width: 0; }
</style>
