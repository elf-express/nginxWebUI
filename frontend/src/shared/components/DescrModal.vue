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
  readAction?: string
  writeAction?: string
  waitForRead?: boolean
}>(), { titleKey: 'commonStr.descr', readAction: 'getDescr', writeAction: 'editDescr' })
const emit = defineEmits<{ saved: [descr: string]; close: [] }>()
const descr = ref('')
const submitting = ref(false)
const waiting = ref(false)

watch(() => props.open, async (open, _, onCleanup) => {
  if (!open) return
  waiting.value = props.waitForRead
  descr.value = ''
  let active = true
  onCleanup(() => { active = false })
  try {
    const value = await post<string | null>(`${props.endpoint}/${props.readAction}`, { id: props.id })
    if (!active) return
    descr.value = value ?? ''
    waiting.value = false
  } catch (error) {
    if (!active) return
    notifyError(error)
    emit('close')
  }
}, { immediate: true })

async function save() {
  if (waiting.value || submitting.value) return
  submitting.value = true
  try {
    const value = descr.value
    await post(`${props.endpoint}/${props.writeAction}`, { id: props.id, descr: value })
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
  <OkModal :open="open" :title="t(titleKey)" :width="500" :submitting="waiting || submitting" @submit="save" @cancel="emit('close')">
    <Textarea v-model:value="descr" :disabled="waiting" class="descr-text" :aria-label="t(titleKey)" />
  </OkModal>
</template>

<style scoped>
.descr-text { height: 200px; }
</style>
