<script setup lang="ts">
import { ref, watch } from 'vue'
import { Select } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchCertPaths } from './api'
import type { CertOption } from './types'

const props = defineProps<{ open: boolean; certList: CertOption[] }>()
const emit = defineEmits<{ selected: [paths: { pem: string; key: string }]; close: [] }>()
const id = ref<string>()
const submitting = ref(false)
let session = 0

watch(() => props.open, (_, __, cleanup) => {
  id.value = undefined
  submitting.value = false
  cleanup(() => { session++ })
}, { immediate: true })

function cancel() {
  // Invalidate the request before the parent propagates open=false.
  session++
  emit('close')
}

async function submit() {
  if (submitting.value) return
  if (!id.value) return emit('close')
  const current = session
  submitting.value = true
  try {
    const paths = await fetchCertPaths(id.value)
    if (current !== session) return
    emit('selected', paths)
    emit('close')
  } catch (error) {
    if (current === session) notifyError(error)
  } finally {
    if (current === session) submitting.value = false
  }
}
</script>

<template>
  <FormModal :open="open" :title="t('serverStr.selectCert')" :width="500" :submitting="submitting" @submit="submit" @cancel="cancel">
    <Select
      id="cert-select" v-model:value="id" show-search option-filter-prop="label" style="width: 100%"
      :placeholder="t('commonStr.pleaseSelect')" :aria-label="t('serverStr.selectCert')" :disabled="submitting"
      :options="certList.map(cert => ({ value: cert.id, label: cert.domain }))"
    />
  </FormModal>
</template>
