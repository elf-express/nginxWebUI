<script setup lang="ts">
import { ref, watch } from 'vue'
import FormModal from '../../shared/components/FormModal.vue'
import ParamListEditor from '../../shared/components/ParamListEditor.vue'
import { t } from '../../shared/i18n'
import { fromParamJson, toParamJson, type ParamRow } from '../../shared/params'

const props = defineProps<{ open: boolean; paramJson: string }>()
const emit = defineEmits<{ 'update:paramJson': [json: string]; close: [] }>()
const expanding = ref(false)
const rows = ref<ParamRow[]>([])

watch(() => props.open, open => {
  expanding.value = false
  if (open) rows.value = fromParamJson(props.paramJson)
}, { immediate: true })

function submit() {
  if (expanding.value) return
  emit('update:paramJson', toParamJson(rows.value, true))
  emit('close')
}
</script>

<template>
  <FormModal :open="open" :title="t('serverStr.extParm')" :width="800" :submitting="expanding" @submit="submit" @cancel="emit('close')">
    <div v-if="open" data-dialog="param-list">
      <ParamListEditor
        v-model="rows" show-position show-template-buttons add-label-key="serverStr.addParm"
        template-label-key="serverStr.addTemplate" template-as-param-label-key="serverStr.addTemplateAsParam"
        batch-input="append" @expanding="expanding = $event"
      />
    </div>
  </FormModal>
</template>
