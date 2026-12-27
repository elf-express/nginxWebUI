<script setup lang="ts">
import { h, ref, watch } from 'vue'
import { Alert, Button, Modal, message } from 'ant-design-vue'
import CommandOutput from '../../shared/components/CommandOutput.vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import DiffModal from '../../shared/components/DiffModal.vue'
import { confirmAction, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { usePagedList } from '../../shared/list/usePagedList'
import { ApiError } from '../../shared/http'
import { notifyError } from '../../shared/notify'
import { clearBaks, fetchBakCompare, fetchBakContent, fetchBakPage, removeBak, restoreBak } from './api'

const props = defineProps<{ open: boolean; canWrite: boolean; beforeAction: () => Promise<void>; canRestore?: () => boolean }>()
const emit = defineEmits<{ close: []; restored: [] }>()
const list = usePagedList(async query => {
  await props.beforeAction()
  return fetchBakPage(query)
})
const columns = [
  { title: t('commonStr.createTime'), dataIndex: 'time', key: 'time' },
  { title: t('commonStr.operation'), key: 'operation' },
]
// Rows scroll inside the table so the pagination stays inside the viewport (1440×900 with 10 rows).
const tableScroll = { y: 'calc(100vh - 360px)' }
const busy = ref(false)
const restoreError = ref('')
const preview = ref<string>()
const comparison = ref<Awaited<ReturnType<typeof fetchBakCompare>>>()
let detailRequest = 0

watch(() => props.open, open => {
  detailRequest++
  preview.value = undefined
  comparison.value = undefined
  restoreError.value = ''
  if (open) void list.goto(1)
}, { immediate: true })

async function showDetail(id: string, compare: boolean) {
  const request = ++detailRequest
  try {
    await props.beforeAction()
    if (compare) {
      const result = await fetchBakCompare(id)
      if (request !== detailRequest) return
      if (typeof result?.pre?.content !== 'string' || typeof result?.bak?.content !== 'string') {
        notifyError(undefined)
        return
      }
      comparison.value = result
    } else {
      const detail = await fetchBakContent(id)
      if (request !== detailRequest) return
      if (typeof detail?.content !== 'string') {
        notifyError(undefined)
        return
      }
      preview.value = detail.content
    }
  } catch (error) {
    if (request === detailRequest) notifyError(error)
  }
}

function restore(id: string) {
  confirmAction('bakStr.restoreNotice', async () => {
    if (busy.value) return
    busy.value = true
    restoreError.value = ''
    try {
      await props.beforeAction()
      if (props.canRestore && !props.canRestore()) {
        message.error(t('confStr.nginxPathInvalid'))
        return
      }
      let notice: string | undefined
      try {
        notice = await restoreBak(id)
      } catch (error) {
        if (error instanceof ApiError && error.message) {
          // 校驗進行中關掉對話框時，區塊已隱藏，改用 toast 讓使用者仍看得到（看到達當下的 open）。
          if (props.open) restoreError.value = error.message
          else message.error({ content: h(CommandOutput, { text: error.message }), duration: 10 })
          return
        }
        throw error
      }
      message.success(t('bakStr.operationSuccess'))
      if (notice) message.warning(notice)
      emit('restored')
      await list.reload()
    } finally {
      busy.value = false
    }
  })
}

function remove(id: string) {
  confirmDelete(async () => {
    await props.beforeAction()
    await removeBak(id)
    await list.afterRemove(1)
  })
}

function clear() {
  confirmAction('bakStr.clearNotice', async () => {
    if (busy.value) return
    busy.value = true
    try {
      await props.beforeAction()
      await clearBaks()
      await list.reload()
    } finally {
      busy.value = false
    }
  })
}
</script>

<template>
  <Modal :open="open" :title="t('bakStr.bakFile')" :width="900" :footer="null" @cancel="emit('close')">
    <Button v-if="canWrite" danger data-action="bak-clear" :disabled="busy" class="clear" @click="clear">{{ t('bakStr.clear') }}</Button>
    <Alert v-if="restoreError" type="error" closable data-role="bak-restore-error" class="restore-error" @close="restoreError = ''">
      <template #message><CommandOutput :text="restoreError" /></template>
    </Alert>
    <Alert v-if="list.loadError.value" type="error" :message="t('commonStr.errorInfo')" show-icon>
      <template #action><Button data-action="bak-reload" @click="list.reload">{{ t('spaStr.reload') }}</Button></template>
    </Alert>
    <PagedTable v-else :list="list" :columns="columns" :scroll="tableScroll">
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'operation'" class="row-actions">
          <Button data-action="bak-content" :data-row-id="record.id" @click="showDetail(record.id, false)">{{ t('bakStr.content') }}</Button>
          <Button data-action="bak-compare" :data-row-id="record.id" @click="showDetail(record.id, true)">{{ t('bakStr.compare') }}</Button>
          <Button v-if="canWrite" data-action="bak-restore" :data-row-id="record.id" :disabled="busy || (canRestore && !canRestore())" @click="restore(record.id)">{{ t('bakStr.restore') }}</Button>
          <Button v-if="canWrite" danger data-action="bak-del" :data-row-id="record.id" @click="remove(record.id)">{{ t('commonStr.del') }}</Button>
        </div>
      </template>
    </PagedTable>
  </Modal>
  <PreviewModal v-if="preview !== undefined" open :text="preview" @close="preview = undefined" />
  <DiffModal v-if="comparison" open side-by-side :title="t('bakStr.compare')" :before="comparison.pre.content" :after="comparison.bak.content"
    :base-text-name="comparison.pre.time" :new-text-name="comparison.bak.time" @close="comparison = undefined" />
</template>

<style scoped>
.row-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.clear { margin-bottom: 12px; }
.restore-error { margin-bottom: 12px; }
</style>
