<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Button } from 'ant-design-vue'
import { DeleteOutlined } from '@ant-design/icons-vue'
import DiffModal from '../../shared/components/DiffModal.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import { confirmAction } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { usePagedList } from '../../shared/list/usePagedList'
import { notifyError } from '../../shared/notify'
import { clearAll, fetchDetail, fetchPage } from './api'

const columns = [
  { title: t('operateLogStr.userName'), dataIndex: 'adminName' },
  { title: t('operateLogStr.operateTime'), dataIndex: 'createTime' },
  { title: t('commonStr.operation'), key: 'operation' },
]
const list = usePagedList(fetchPage)
onMounted(list.reload)

const detail = ref<Awaited<ReturnType<typeof fetchDetail>>>()
const loadingDetail = ref(false)

async function showDetail(id: string) {
  loadingDetail.value = true
  try {
    detail.value = await fetchDetail(id)
  } catch (error) {
    notifyError(error)
  } finally {
    loadingDetail.value = false
  }
}

function clear() {
  confirmAction('commonStr.confirmDel', async () => {
    await clearAll()
    await list.goto(1)
  })
}
</script>

<template>
  <PageFrame title-key="menuStr.operateLog" :load-error="list.loadError.value" @reload="list.reload">
    <template #toolbar>
      <Button type="primary" danger :disabled="loadingDetail" @click="clear">
        <template #icon><DeleteOutlined /></template>
        {{ t('operateLogStr.clear') }}
      </Button>
    </template>
    <PagedTable :columns="columns" :list="list">
      <template #bodyCell="{ column, record }">
        <Button v-if="column.key === 'operation'" :disabled="loadingDetail" @click="showDetail(record.id)">
          {{ t('bakStr.content') }}
        </Button>
      </template>
    </PagedTable>
    <DiffModal
      v-if="detail"
      open
      :title="t('bakStr.compare')"
      :before="detail.beforeConf"
      :after="detail.afterConf"
      :base-text-name="t('operateLogStr.base')"
      :new-text-name="t('operateLogStr.next')"
      @close="detail = undefined"
    />
  </PageFrame>
</template>
