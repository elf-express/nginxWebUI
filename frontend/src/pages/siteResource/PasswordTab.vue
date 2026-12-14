<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, type TableColumnsType } from 'ant-design-vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import { confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import type { usePagedList } from '../../shared/list/usePagedList'
import { notifyError } from '../../shared/notify'
import { fetchPassword, removePasswords } from './api'
import PasswordFormModal, { type PasswordForm } from './PasswordFormModal.vue'

const props = defineProps<{ list: ReturnType<typeof usePagedList> }>()

const columns: TableColumnsType = [
  { title: t('passwordStr.name'), dataIndex: 'name' },
  { title: t('passwordStr.descr'), dataIndex: 'descr' },
  { title: t('passwordStr.path'), dataIndex: 'path' },
  { title: t('commonStr.operation'), key: 'operation' },
]
const selected = ref<string[]>([])
const editing = ref<PasswordForm>()
const loadingDetail = ref(false)
watch(() => props.list.records.value, () => { selected.value = [] })

async function edit(id: string) {
  loadingDetail.value = true
  try {
    const password = await fetchPassword(id)
    editing.value = { id: password.id, name: password.name, pass: password.pass ?? '', descr: password.descr ?? '' }
  } catch (error) {
    notifyError(error)
  } finally {
    loadingDetail.value = false
  }
}

function saved() {
  editing.value = undefined
  void props.list.reload()
}

async function remove(ids: string[]) {
  await removePasswords(ids)
  await props.list.afterRemove(ids.length)
}

function removeMany() {
  confirmBatchDelete(selected.value, async (ids) => {
    try {
      await remove(ids)
    } catch (error) {
      notifyError(error, 'commonStr.requestFailed')
    }
  })
}
</script>

<template>
  <div class="password-tab">
    <div class="tab-toolbar">
      <Button type="primary" :disabled="loadingDetail" @click="editing = { id: '', name: '', pass: '', descr: '' }">
        {{ t('commonStr.add') }}
      </Button>
      <Button danger :disabled="loadingDetail || list.loading.value" @click="removeMany">{{ t('commonStr.delAll') }}</Button>
    </div>
    <PagedTable v-model:selected="selected" selectable :columns="columns" :list="list">
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'operation'" class="actions">
          <Button :disabled="loadingDetail" @click="edit(record.id)">{{ t('commonStr.edit') }}</Button>
          <Button danger :disabled="loadingDetail" @click="confirmDelete(() => remove([record.id]))">{{ t('commonStr.del') }}</Button>
        </div>
      </template>
    </PagedTable>
    <PasswordFormModal v-if="editing" :initial="editing" @saved="saved" @cancel="editing = undefined" />
  </div>
</template>

<style scoped>
.tab-toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
:deep(.ant-table-cell) { overflow-wrap: anywhere; }
</style>
