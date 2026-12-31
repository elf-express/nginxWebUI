<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Button, DatePicker, Input, Modal, Select, message } from 'ant-design-vue'
import FilePickButton from '../../../shared/components/FilePickButton.vue'
import ServerFilePicker from '../../../shared/components/ServerFilePicker.vue'
import { ApiError } from '../../../shared/http'
import { getLang, t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { fetchCertDetail, saveCert, uploadCertFile } from '../api'
import {
  DNS_PROVIDERS, PASSWORD_FIELDS, certFormFromDetail, certFormParams, emptyCertForm, providerText, secretPlaceholder, validateCertForm,
  withKey, withPem, type CertForm, type DnsFieldName,
} from '../certForm'
import { pickerLocaleOf } from '../pickerLocale'

type FileKind = 'pem' | 'key'

const props = defineProps<{
  open: boolean
  mode: 'add' | 'edit' | 'clone'
  /** 編輯或複製的來源 */
  certId?: string
  readonly: boolean
}>()
const emit = defineEmits<{ saved: []; close: [] }>()

/** null＝對話框關著或還在讀取。每次開窗都是新物件：晚到的回應以它判斷是不是同一次開窗 */
const form = ref<CertForm | null>(null)
const uploading = ref<FileKind | null>(null)
const picking = ref<FileKind | null>(null)
const submitting = ref(false)
/** 已要求開窗、資料還沒回來 */
const reading = computed(() => props.open && !form.value)

const pickerLocale = pickerLocaleOf(getLang())
const timeFormat = 'YYYY-MM-DD HH:mm:ss'
const typeOptions = [
  { value: '2', label: `${t('certStr.byDns')} (${t('certStr.recommend')})` },
  { value: '0', label: t('certStr.byApply') },
  { value: '1', label: t('certStr.manualUp') },
]
const encryptionOptions = [{ value: 'RSA' }, { value: 'ECC' }]
const providerOptions = DNS_PROVIDERS.map((p) => ({ value: p.value, label: providerText(p) }))
const fileKinds = ['pem', 'key'] as const
const times = [
  { name: 'makeTime', label: t('certStr.signTime') },
  { name: 'endTime', label: t('certStr.endTime') },
] as const

const dnsFields = computed(() => DNS_PROVIDERS.find((p) => p.value === form.value?.state.dnsType)?.fields ?? [])

watch([() => props.open, () => props.mode, () => props.certId], async ([open, mode, certId], _, onCleanup) => {
  form.value = null
  uploading.value = null
  picking.value = null
  if (!open) return
  if (mode === 'add') {
    form.value = emptyCertForm()
    return
  }
  let active = true
  onCleanup(() => { active = false })
  try {
    const detail = await fetchCertDetail(certId!)
    if (!active) return
    if (!detail) throw new ApiError('')
    form.value = certFormFromDetail(detail, mode)
  } catch (err) {
    if (!active) return
    notifyError(err)
    emit('close')
  }
}, { immediate: true })
onBeforeUnmount(() => { form.value = null })

function dnsValue({ state }: CertForm, name: DnsFieldName): string {
  return name === 'cfAccountId' || name === 'cfZoneId' ? state[name] : state.secrets[name]
}

function setDnsValue({ state }: CertForm, name: DnsFieldName, value: string): void {
  if (name === 'cfAccountId' || name === 'cfZoneId') state[name] = value
  else state.secrets[name] = value
}

/** 機密欄位的 placeholder 與輸入型別；cfAccountId、cfZoneId 不是機密 */
function dnsInputProps({ meta }: CertForm, name: DnsFieldName): { type: 'text' | 'password'; autocomplete?: string; placeholder?: string } {
  if (name === 'cfAccountId' || name === 'cfZoneId') return { type: 'text' }
  const placeholder = secretPlaceholder(name, meta.secretSet[name])
  return PASSWORD_FIELDS.includes(name) ? { type: 'password', autocomplete: 'new-password', placeholder } : { type: 'text', placeholder }
}

function setFile(current: CertForm, kind: FileKind, path: string, label: string): void {
  current.state = kind === 'pem' ? withPem(current.state, path, label, current.meta) : withKey(current.state, path, label)
}

async function upload(kind: FileKind, file: File | null): Promise<void> {
  const current = form.value
  if (!file || !current || uploading.value) return
  uploading.value = kind
  try {
    // 關窗後才回來時，改到的是已丟棄的表單
    setFile(current, kind, await uploadCertFile(file), file.name)
  } catch (err) {
    if (form.value === current) notifyError(err)
  }
  if (form.value === current) uploading.value = null
}

async function submit(): Promise<void> {
  const current = form.value
  if (!current || submitting.value || uploading.value) return
  const error = validateCertForm(current.state, current.meta)
  if (error) {
    message.warning(t(error))
    return
  }
  submitting.value = true
  try {
    await saveCert(certFormParams(current.state, current.meta))
    emit('saved')
    emit('close')
  } catch (err) {
    if (form.value === current) notifyError(err)
  } finally {
    submitting.value = false
  }
}

// 送出中不能關窗，否則結果回來時會關掉之後開的另一個對話框
function close(): void {
  if (!submitting.value) emit('close')
}

defineExpose({ submitting, reading })
</script>

<template>
  <Modal
    v-if="open && form"
    :open="open"
    :title="t(mode === 'add' ? 'certStr.add' : 'certStr.edit')"
    :width="800"
    :style="{ maxWidth: '90vw' }"
    @cancel="close"
  >
    <div class="cert-field">
      <label class="cert-label" for="cert-domain">{{ t('certStr.domain') }}</label>
      <Input id="cert-domain" v-model:value="form.state.domain" :placeholder="t('certStr.support')" :disabled="readonly || form.meta.lockDomain" />
    </div>
    <div class="cert-field">
      <label class="cert-label" for="cert-type">{{ t('certStr.getWay') }}</label>
      <!-- 上傳中不能換取得方式：換了 pem 要不要清空時間，看的是當下的取得方式 -->
      <Select
        id="cert-type"
        v-model:value="form.state.type"
        class="cert-select"
        :options="typeOptions"
        :disabled="readonly || form.meta.lockTypeAndEncryption || !!uploading"
      />
    </div>
    <div v-if="form.state.type !== '1'" class="cert-field">
      <label class="cert-label" for="cert-encryption">{{ t('certStr.encryption') }}</label>
      <Select
        id="cert-encryption"
        v-model:value="form.state.encryption"
        class="cert-select"
        :options="encryptionOptions"
        :disabled="readonly || form.meta.lockTypeAndEncryption"
      />
    </div>
    <template v-if="form.state.type === '0'">
      <div class="cert-field">
        <label class="cert-label" for="cert-dnsType">{{ t('certStr.dnsProvider') }}</label>
        <Select id="cert-dnsType" v-model:value="form.state.dnsType" class="cert-select" :options="providerOptions" :disabled="readonly" />
      </div>
      <div v-for="field in dnsFields" :key="field.name" class="cert-field">
        <label class="cert-label" :for="`cert-${field.name}`">{{ field.label }}</label>
        <Input
          :id="`cert-${field.name}`"
          v-bind="dnsInputProps(form, field.name)"
          :value="dnsValue(form, field.name)"
          :disabled="readonly"
          @update:value="setDnsValue(form!, field.name, $event)"
        />
      </div>
    </template>
    <template v-if="form.state.type === '1'">
      <div v-for="kind in fileKinds" :key="kind" class="cert-field" role="group" :aria-labelledby="`cert-${kind}-label`">
        <span :id="`cert-${kind}-label`" class="cert-label">{{ kind }} {{ t('commonStr.file') }}</span>
        <div class="cert-file">
          <template v-if="!readonly">
            <FilePickButton
              :label="`${t('commonStr.upload')} ${kind}`"
              :data-action="`cert-upload-${kind}`"
              :loading="uploading === kind"
              :disabled="!!uploading || submitting"
              @picked="upload(kind, $event)"
            />
            <Button :data-action="`cert-pick-${kind}`" :disabled="!!uploading || submitting" @click="picking = kind">{{ t('commonStr.selectPath') }}</Button>
          </template>
          <span :class="`${kind}-path`">{{ form.state[`${kind}Label`] }}</span>
        </div>
      </div>
      <div v-for="time in times" :key="time.name" class="cert-field">
        <label class="cert-label" :for="`cert-${time.name}`">{{ time.label }}</label>
        <DatePicker
          :id="`cert-${time.name}`"
          :value="form.state[time.name]"
          show-time
          :locale="pickerLocale"
          :format="timeFormat"
          :value-format="timeFormat"
          :disabled="readonly"
          @update:value="form!.state[time.name] = String($event ?? '')"
        />
      </div>
    </template>
    <template #footer>
      <Button v-if="!readonly" type="primary" data-action="cert-submit" :loading="submitting" :disabled="submitting || !!uploading" @click="submit">
        {{ t('commonStr.submit') }}
      </Button>
      <Button data-action="cert-close" :disabled="submitting" @click="close">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
  <ServerFilePicker :open="!!picking" @select="form && picking && setFile(form, picking, $event, $event)" @close="picking = null" />
</template>

<style scoped>
.cert-field { margin-bottom: 12px; }
.cert-label { display: block; margin-bottom: 4px; }
.cert-select { width: 260px; max-width: 100%; }
.cert-file { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.pem-path, .key-path { color: #52514E; overflow-wrap: anywhere; }
</style>
