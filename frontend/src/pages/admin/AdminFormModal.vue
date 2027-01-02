<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { Form, FormItem, Input, InputPassword, Select, TreeSelect, Typography } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveAdmin, type AdminForm } from './api'
import { cascadeGroups, checkPasswords, validateAdmin, type AdminTreeNode } from './form'

const props = defineProps<{ initial: AdminForm; tree: AdminTreeNode[] }>()
const emit = defineEmits<{ saved: []; close: [] }>()

type Field = 'name' | 'pass' | 'repeat'

const form = reactive({ ...props.initial })
/** 只有添加時才有的兩欄 */
const passwords = reactive({ pass: '', repeat: '' })
const error = ref<{ field: Field; key: string } | null>(null)
const cleared = ref(false)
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

const focus = (field: Field) => nextTick(() => document.getElementById(`admin-account-${field}`)?.focus())

function edit(field: Field, value: string) {
  if (field === 'name') form.name = value
  else passwords[field] = value
  if (error.value?.field !== field) return
  error.value = null
  cleared.value = true
}

function check(): typeof error.value {
  const key = validateAdmin(form)
  if (key) return { field: 'name', key }
  return form.id ? null : checkPasswords(passwords.pass, passwords.repeat)
}

async function submit() {
  if (submitting.value) return
  cleared.value = false
  error.value = check()
  if (error.value) return focus(error.value.field)
  submitting.value = true
  try {
    await saveAdmin(form, form.id ? undefined : passwords.pass)
    emit('saved')
  } catch (e) {
    notifyError(e)
  } finally {
    submitting.value = false
  }
}

onMounted(() => focus('name'))
</script>

<template>
  <FormModal
    open
    :title="t(form.id ? 'commonStr.edit' : 'adminStr.add')"
    :submitting="submitting"
    :width="450"
    :cancel-button-props="{ disabled: submitting }"
    :live-text="cleared ? t('commonStr.errorCleared') : ''"
    @submit="submit"
    @cancel="!submitting && emit('close')"
  >
    <Form layout="vertical" :disabled="submitting" :aria-busy="submitting">
      <FormItem
        :label="t('adminStr.name')"
        html-for="admin-account-name"
        required
        :validate-status="error?.field === 'name' ? 'error' : undefined"
      >
        <Input
          id="admin-account-name"
          :value="form.name"
          :aria-invalid="error?.field === 'name' ? 'true' : undefined"
          :aria-describedby="error?.field === 'name' ? 'admin-account-name-error' : undefined"
          @update:value="edit('name', $event)"
        />
        <template v-if="error?.field === 'name'" #help><span id="admin-account-name-error">{{ t(error.key) }}</span></template>
      </FormItem>
      <template v-if="!form.id">
        <FormItem
          :label="t('adminStr.pass')"
          html-for="admin-account-pass"
          required
          :validate-status="error?.field === 'pass' ? 'error' : undefined"
        >
          <InputPassword
            id="admin-account-pass"
            :value="passwords.pass"
            autocomplete="new-password"
            :aria-invalid="error?.field === 'pass' ? 'true' : undefined"
            :aria-describedby="error?.field === 'pass' ? 'admin-account-pass-error' : undefined"
            @update:value="edit('pass', $event)"
          />
          <template v-if="error?.field === 'pass'" #help><span id="admin-account-pass-error">{{ t(error.key) }}</span></template>
        </FormItem>
        <FormItem
          :label="t('loginStr.repeatPass')"
          html-for="admin-account-repeat"
          required
          :validate-status="error?.field === 'repeat' ? 'error' : undefined"
        >
          <InputPassword
            id="admin-account-repeat"
            :value="passwords.repeat"
            autocomplete="new-password"
            :aria-invalid="error?.field === 'repeat' ? 'true' : undefined"
            :aria-describedby="error?.field === 'repeat' ? 'admin-account-tips admin-account-repeat-error' : 'admin-account-tips'"
            @update:value="edit('repeat', $event)"
          />
          <!-- 不用 extra：它會排在錯誤下面，設計稿是提示在上 -->
          <Typography.Text id="admin-account-tips" type="secondary">{{ t('loginStr.tips') }}</Typography.Text>
          <template v-if="error?.field === 'repeat'" #help><span id="admin-account-repeat-error">{{ t(error.key) }}</span></template>
        </FormItem>
      </template>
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
