<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Form, FormItem, Input, Select, TreeSelect, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveAdmin, type AdminForm } from './api'
import { cascadeGroups, validateAdmin, type AdminTreeNode } from './form'

const props = defineProps<{ initial: AdminForm; tree: AdminTreeNode[] }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const form = reactive({ ...props.initial })
const submitting = ref(false)
const api = computed({
  get: () => String(form.api),
  set: (value: string) => { form.api = value === 'true' },
})
const groups = computed({
  get: () => form.parentId.map(value => ({ value })),
  set: (value: { value: string }[]) => { form.parentId = cascadeGroups(props.tree, form.parentId, value.map(node => node.value)) },
})
const apiOptions = [
  { value: 'false', label: t('commonStr.no') },
  { value: 'true', label: t('commonStr.yes') },
]
const typeOptions = [
  { value: 0, label: t('adminStr.adminUser') },
  { value: 1, label: t('adminStr.limitUser') },
]

async function submit() {
  if (submitting.value) return
  const errorKey = validateAdmin(form)
  if (errorKey) {
    message.warning(t(errorKey))
    return
  }
  submitting.value = true
  try {
    await saveAdmin(form)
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
    open
    :title="t(form.id ? 'commonStr.edit' : 'adminStr.add')"
    :submitting="submitting"
    :width="450"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Form layout="vertical" :disabled="submitting">
      <FormItem :label="t('adminStr.name')" html-for="admin-account-name" required>
        <Input id="admin-account-name" v-model:value="form.name" />
      </FormItem>
      <FormItem :label="t('adminStr.api')" html-for="admin-account-api">
        <Select id="admin-account-api" v-model:value="api" :options="apiOptions" :virtual="false" />
      </FormItem>
      <FormItem :label="t('adminStr.userType')" html-for="admin-account-type">
        <Select id="admin-account-type" v-model:value="form.type" :options="typeOptions" :virtual="false" />
      </FormItem>
      <FormItem v-if="form.type === 1" :label="t('adminStr.remotePermission')" html-for="admin-account-groups">
        <TreeSelect
          id="admin-account-groups"
          v-model:value="groups"
          :tree-data="tree"
          :show-checked-strategy="TreeSelect.SHOW_ALL"
          multiple
          tree-checkable
          tree-check-strictly
          tree-default-expand-all
        />
      </FormItem>
    </Form>
  </FormModal>
</template>
