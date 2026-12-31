<script setup lang="ts">
import { ref, watch } from 'vue'
import { Checkbox, Input } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveGuide } from './api'
import { defaultGuideForm, GUIDE_ROWS, guidePayload } from './guide'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()
const form = ref(defaultGuideForm())
const submitting = ref(false)
watch(
  () => props.open,
  (open) => {
    if (open) form.value = defaultGuideForm()
  },
)

async function submit() {
  if (submitting.value) return
  submitting.value = true
  try {
    await saveGuide(guidePayload(form.value))
    emit('saved')
    emit('close')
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
    :title="t('httpStr.guide')"
    :width="800"
    :submitting="submitting"
    @cancel="emit('close')"
    @submit="submit"
  >
    <div class="guide-row" v-for="row in GUIDE_ROWS" :key="row.name">
      <label :for="'guide-' + row.name">{{
        'label' in row
          ? row.label
          : row.name === 'logStatus' || row.name === 'webSocket'
            ? t('httpStr.' + row.name)
            : row.name
      }}</label>
      <div v-if="row.name === 'gzipTypes'" role="group" aria-label="gzip_types">
        <Checkbox v-for="(_, key) in form.gzipTypes" :key="key" v-model:checked="form.gzipTypes[key]">{{
          key
        }}</Checkbox>
      </div>
      <Input
        v-else-if="'unit' in row"
        :id="'guide-' + row.name"
        v-model:value="form[row.name]"
        :prefix="row.unit === 'k' ? 'KB' : row.unit === 'm' ? 'MB' : row.unit"
      />
      <Checkbox v-else :id="'guide-' + row.name" v-model:checked="form[row.name]" />
      <span
        >{{ row.name === 'keepalive_timeout' ? t('httpStr.second') + ' ' : ''
        }}{{ t('httpStr.' + row.tip) }}</span
      >
    </div>
  </FormModal>
</template>
<style scoped>
.guide-row {
  display: grid;
  grid-template-columns: 1fr 1fr 1.4fr;
  align-items: center;
  gap: 12px;
  padding: 7px 0;
  overflow-wrap: anywhere;
}
.guide-row > span {
  color: #52514E;
}
@media (max-width: 620px) {
  .guide-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}
</style>
