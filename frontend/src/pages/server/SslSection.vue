<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { Button, Checkbox, Input, Select } from 'ant-design-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { uploadCertFile } from './api'
import CertSelectModal from './CertSelectModal.vue'
import type { ServerForm } from './form'
import type { CertOption } from './types'

defineProps<{ certList: CertOption[] }>()
const form = defineModel<ServerForm>('form', { required: true })
const emit = defineEmits<{ uploading: [busy: boolean] }>()
const selecting = ref(false)
const picking = ref<'pem' | 'key'>()
const uploading = ref<'pem' | 'key'>()
// 這次開啟期間各欄位上傳成功回傳的代號；欄位值仍等於代號時只顯示檔名
const tickets = ref<Partial<Record<'pem' | 'key', string>>>({})
let active = true
onBeforeUnmount(() => { active = false })

const files = [
  { key: 'pem', label: 'serverStr.pemPath', upload: 'serverStr.uploadPem' },
  { key: 'key', label: 'serverStr.keyPath', upload: 'serverStr.uploadKey' },
] as const
const versions = ['TLSv1.2', 'TLSv1.3'] as const
const http2Options = [
  { value: 2, label: t('commonStr.yes') + ' (' + t('serverStr.http2New') + ')' },
  { value: 1, label: t('commonStr.yes') + ' (' + t('serverStr.http2Old') + ')' },
  { value: 0, label: t('commonStr.no') },
]

function setPaths(paths: Partial<Pick<ServerForm, 'pem' | 'key'>>) {
  form.value = { ...form.value, ...paths }
}

async function upload(key: 'pem' | 'key', file: File | null) {
  if (!file || uploading.value) return
  uploading.value = key
  emit('uploading', true)
  try {
    const path = await uploadCertFile(file)
    if (active) {
      tickets.value = { ...tickets.value, [key]: path }
      setPaths({ [key]: path })
    }
  } catch (error) {
    if (active) notifyError(error)
  } finally {
    uploading.value = undefined
    if (active) emit('uploading', false)
  }
}

function shownPath(key: 'pem' | 'key') {
  const value = form.value[key]
  return value !== '' && value === tickets.value[key] ? value.slice(value.lastIndexOf('/') + 1) : value
}

function toggleTls(version: ServerForm['tls'][number], checked: boolean) {
  form.value = { ...form.value, tls: versions.filter(v => v === version ? checked : form.value.tls.includes(v)) }
}
</script>

<template>
  <template v-if="form.ssl === 1">
    <div class="server-field">
      <Button data-action="select-cert" :disabled="!!uploading" @click="selecting = true">{{ t('serverStr.selectCert') }}</Button>
    </div>
    <div v-for="file in files" :key="file.key" class="server-field">
      <span>{{ t(file.label) }}</span>
      <FilePickButton :label="t(file.upload)" :loading="uploading === file.key" :disabled="!!uploading" @picked="upload(file.key, $event)" />
      <Button :data-action="'pick-' + file.key" :disabled="!!uploading" @click="picking = file.key">{{ t('commonStr.selectPath') }}</Button>
      <span :class="file.key + '-path'">{{ shownPath(file.key) }}</span>
    </div>
    <div class="server-field">
      <label for="server-http2">{{ t('serverStr.http2') }}</label>
      <Select id="server-http2" v-model:value="form.http2" :options="http2Options" :aria-label="t('serverStr.http2')" />
    </div>
    <div class="server-field">
      <span>{{ t('serverStr.protocols') }}</span>
      <Checkbox
        v-for="version in versions" :key="version" :checked="form.tls.includes(version)"
        @update:checked="toggleTls(version, $event === true)"
      >{{ version }}</Checkbox>
    </div>
    <template v-if="form.proxyType === 0">
      <div class="server-field">
        <label for="server-rewrite">{{ t('serverStr.httpToHttps') }}</label>
        <Select
          id="server-rewrite" v-model:value="form.rewrite" :aria-label="t('serverStr.httpToHttps')"
          :options="[{ value: 1, label: t('commonStr.yes') }, { value: 0, label: t('commonStr.no') }]"
        />
      </div>
      <div v-if="form.rewrite === 1" class="server-field">
        <label for="server-rewriteIp">{{ t('serverStr.rewriteListen') }}</label>
        <Input id="server-rewriteIp" v-model:value="form.rewriteIp" :placeholder="t('serverStr.ipDefault')" :aria-label="t('serverStr.rewriteListen') + ' IP'" />
        <Input id="server-rewritePort" v-model:value="form.rewritePort" :placeholder="t('serverStr.port')" :aria-label="t('serverStr.rewriteListen') + ' ' + t('serverStr.port')" />
      </div>
    </template>
    <CertSelectModal :open="selecting" :cert-list="certList" @selected="setPaths" @close="selecting = false" />
    <ServerFilePicker :open="!!picking" @select="picking && setPaths({ [picking]: $event })" @close="picking = undefined" />
  </template>
</template>
