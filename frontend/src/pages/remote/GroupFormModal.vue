<script setup lang="ts">
import { ref, watch } from 'vue'
import { Input, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import TreePicker from '../../shared/components/TreePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { toPickerValue, type PickerNode } from '../../shared/tree'
import { saveGroup } from './api'
import type { GroupForm } from './types'

const props = defineProps<{
  open: boolean
  initial: GroupForm | null
  groupTree: PickerNode[]
  disabledValues: string[]
}>()
const emit = defineEmits<{ saved: []; cancel: [] }>()
const submitting = ref(false)
const name = ref('')
const parentId = ref('')

watch(() => props.open, open => {
  if (!open) return
  name.value = props.initial?.name ?? ''
  parentId.value = toPickerValue(props.initial?.parentId, true)
}, { immediate: true })

async function submit() {
  if (submitting.value) return
  if (!name.value.trim()) {
    message.warning(t('remoteStr.notFill'))
    return
  }
  submitting.value = true
  try {
    await saveGroup({ id: props.initial?.id ?? '', name: name.value, parentId: parentId.value })
    emit('saved')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <FormModal
    :open="open" :title="t(initial ? 'remoteStr.editGroup' : 'remoteStr.addGroup')" :width="420"
    :submitting="submitting" @submit="submit" @cancel="!submitting && emit('cancel')"
  >
    <div data-dialog="group-form" class="fields">
      <label for="group-name">{{ t('commonStr.name') }}</label>
      <Input id="group-name" v-model:value="name" />
      <label for="group-parent">{{ t('remoteStr.groupParent') }}</label>
      <TreePicker id="group-parent" v-model:value="parentId" :tree-data="groupTree" :disabled-values="disabledValues" />
    </div>
  </FormModal>
</template>

<style scoped>
.fields {
  display: grid;
  grid-template-columns: fit-content(35%) minmax(0, 1fr);
  gap: 12px;
  align-items: center;
}
</style>
