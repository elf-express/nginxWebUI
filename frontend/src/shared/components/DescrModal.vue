<script setup lang="ts">
import { ref, watch } from 'vue'
import { Textarea } from 'ant-design-vue'
import OkModal from './OkModal.vue'
import { post } from '../http'
import { t } from '../i18n'
import { notifyError } from '../notify'

const props = withDefaults(defineProps<{
  open: boolean
  endpoint: string
  id: string
  titleKey?: string
}>(), { titleKey: 'commonStr.descr' })
const emit = defineEmits<{ saved: [descr: string]; close: [] }>()
const descr = ref('')
const submitting = ref(false)

watch(() => props.open, async (open, _, onCleanup) => {
  if (!open) return
  descr.value = ''
  let active = true
  onCleanup(() => { active = false })
  try {
    const value = await post<string | null>(`${props.endpoint}/getDescr`, { id: props.id })
    if (active) descr.value = value ?? ''
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })

async function save() {
  if (submitting.value) return
  submitting.value = true
  try {
    const value = descr.value
    await post(`${props.endpoint}/editDescr`, { id: props.id, descr: value })
    emit('saved', value)
    emit('close')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <OkModal :open="open" :title="t(titleKey)" :width="500" :submitting="submitting" @submit="save" @cancel="emit('close')">
    <Textarea v-model:value="descr" class="descr-text" :aria-label="t(titleKey)" />
  </OkModal>
</template>

<style scoped>
.descr-text { height: 200px; }
</style>
