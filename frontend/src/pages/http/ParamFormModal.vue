<script setup lang="ts">
import { ref, watch } from 'vue'
import { Input, Textarea, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchDetail, saveParam } from './api'

const props = defineProps<{ open: boolean; id?: string }>()
const emit = defineEmits<{ saved: []; close: [] }>()
const form = ref({ id: '', name: '', value: '' })
const ready = ref(false)
const submitting = ref(false)
watch(
  () => [props.open, props.id] as const,
  async ([open, id], _, onCleanup) => {
    let stale = false
    onCleanup(() => {
      stale = true
    })
    ready.value = false
    if (!open) return
    form.value = { id: '', name: '', value: '' }
    if (id) {
      try {
        const detail = await fetchDetail(id)
        if (stale) return
        if (!detail) throw new Error('Missing HTTP detail')
        form.value = { id, name: detail.name, value: detail.value ?? '' }
      } catch (error) {
        if (!stale) {
          notifyError(error)
          emit('close')
        }
        return
      }
    }
    ready.value = true
  },
  { immediate: true },
)

async function submit() {
  if (submitting.value) return
  if (!form.value.name.trim()) {
    message.warning(t('httpStr.noname'))
    return
  }
  submitting.value = true
  try {
    await saveParam(form.value)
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
    :open="open && ready"
    :title="t(id ? 'httpStr.edit' : 'httpStr.add')"
    :submitting="submitting"
    @cancel="emit('close')"
    @submit="submit"
  >
    <label for="http-name">{{ t('commonStr.name') }}</label>
    <Input id="http-name" v-model:value="form.name" />
    <label for="http-value">{{ t('commonStr.value') }}</label>
    <Textarea id="http-value" v-model:value="form.value" :rows="4" />
  </FormModal>
</template>
<style scoped>
label {
  display: block;
  margin: 12px 0 4px;
}
</style>
