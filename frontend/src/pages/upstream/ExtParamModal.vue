<script setup lang="ts">
import { ref, watch } from 'vue'
import FormModal from '../../shared/components/FormModal.vue'
import ParamListEditor from '../../shared/components/ParamListEditor.vue'
import { t } from '../../shared/i18n'
import type { ParamRow } from '../../shared/params'

const props = defineProps<{ open: boolean; modelValue: ParamRow[] }>()
const emit = defineEmits<{ 'update:modelValue': [rows: ParamRow[]]; close: [] }>()

// 內部複製一份：確定才寫回表單，關閉丟棄變更
const rows = ref<ParamRow[]>([])
watch(() => props.open, open => {
  if (open) rows.value = props.modelValue.map(row => ({ ...row }))
}, { immediate: true })

function confirm() {
  emit('update:modelValue', rows.value.map(row => ({ ...row })))
  emit('close')
}
</script>

<template>
  <FormModal :open="open" :title="t('upstreamStr.extParam')" :width="800" :submitting="false" @submit="confirm" @cancel="emit('close')">
    <ParamListEditor v-model="rows" show-position show-template-buttons add-label-key="upstreamStr.addParam" />
  </FormModal>
</template>
