<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { Button, Modal } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import { confirmDelete, confirmBatchDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { usePagedList } from '../../shared/list/usePagedList'
import { notifyError } from '../../shared/notify'
import { downloadLog, fetchDetail, fetchPage, removeLogs, tailUrl } from './api'
import type { LogForm } from './form'
import LogFormModal from './LogFormModal.vue'

const columns = [
  { title: t('logStr.path'), dataIndex: 'path' },
  { title: t('commonStr.operation'), key: 'operation' },
]
const list = usePagedList(fetchPage)
const selected = ref<string[]>([])
const editing = ref<LogForm>()
const loadingDetail = ref(false)
const tail = ref<LogForm>()
onMounted(list.reload)
watch(list.records, () => { selected.value = [] })

async function edit(id: string) {
  loadingDetail.value = true
  try {
    editing.value = await fetchDetail(id)
  } catch (error) {
    notifyError(error)
  } finally {
    loadingDetail.value = false
  }
}

function saved() {
  editing.value = undefined
  void list.reload()
}

async function remove(ids: string[]) {
  await removeLogs(ids)
  await list.afterRemove(ids.length)
}
</script>

<template>
  <PageFrame title-key="menuStr.log" :load-error="list.loadError.value" @reload="list.reload">
    <template #toolbar>
      <Button type="primary" :disabled="loadingDetail" @click="editing = { id: '', path: '' }">
        {{ t('logStr.add') }}
      </Button>
      <Button danger :disabled="loadingDetail || list.loading.value" @click="confirmBatchDelete(selected, remove)">
        {{ t('commonStr.delAll') }}
      </Button>
    </template>
    <PagedTable v-model:selected="selected" selectable :columns="columns" :list="list">
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'operation'" class="actions">
          <Button :disabled="loadingDetail" @click="tail = { id: record.id, path: record.path }">{{ t('logStr.tail') }}</Button>
          <Button @click="downloadLog(record.id)">{{ t('logStr.download') }}</Button>
          <Button :disabled="loadingDetail" @click="edit(record.id)">{{ t('commonStr.edit') }}</Button>
          <Button danger :disabled="loadingDetail" @click="confirmDelete(() => remove([record.id]))">
            {{ t('commonStr.del') }}
          </Button>
        </div>
      </template>
    </PagedTable>
    <LogFormModal v-if="editing" :initial="editing" @saved="saved" @cancel="editing = undefined" />
    <Modal :open="!!tail" :title="tail?.path" width="90vw" centered :footer="null" destroy-on-close @cancel="tail = undefined">
      <iframe v-if="tail" :title="t('logStr.viewerTitle')" :src="tailUrl(tail.id)" />
    </Modal>
  </PageFrame>
</template>

<style scoped>
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
iframe { display: block; width: 100%; height: 90vh; border: 0; }
:deep(.ant-table-cell) { overflow-wrap: anywhere; }
</style>
