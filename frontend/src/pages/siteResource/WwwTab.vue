<script setup lang="ts">
import { ref } from 'vue'
import { Button, message, type TableColumnsType } from 'ant-design-vue'
import DescrModal from '../../shared/components/DescrModal.vue'
import PlainTable from '../../shared/components/PlainTable.vue'
import { copyText } from '../../shared/clipboard'
import { confirmAction, confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { cleanWww, fetchWww, removeWww, type WwwRow } from './api'
import WwwFormModal from './WwwFormModal.vue'

defineProps<{ loading: boolean }>()
const records = defineModel<WwwRow[]>('records', { required: true })
const emit = defineEmits<{ reload: [] }>()

const columns: TableColumnsType = [
  { title: t('commonStr.path'), key: 'dir' },
  { title: t('commonStr.descr'), key: 'descr', width: 400 },
  { title: t('commonStr.operation'), key: 'operation' },
]
const selected = ref<string[]>([])
/** undefined：關閉；id 空字串：新增 */
const editing = ref<{ id: string; dir: string }>()
const loadingDetail = ref(false)
const descrId = ref<string>()

async function copy(dir: string) {
  try {
    await copyText(dir)
    message.success(t('wwwStr.cpoySuccess'))
  } catch (error) {
    notifyError(error)
  }
}

async function edit(id: string) {
  loadingDetail.value = true
  try {
    const www = await fetchWww(id)
    editing.value = { id: www.id, dir: www.dir }
  } catch (error) {
    notifyError(error)
  } finally {
    loadingDetail.value = false
  }
}

function saved() {
  editing.value = undefined
  emit('reload')
}

function clean(id: string) {
  confirmAction('wwwStr.clean', async () => {
    await cleanWww(id)
    message.success(t('wwwStr.cleanSuccess'))
  })
}

async function remove(ids: string[]) {
  await removeWww(ids)
  selected.value = []
  emit('reload')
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

function descrSaved(id: string, descr: string) {
  records.value = records.value.map(row => (row.id === id ? { ...row, descr } : row))
}
</script>

<template>
  <div class="www-tab">
    <div class="tab-toolbar">
      <Button type="primary" :disabled="loadingDetail" @click="editing = { id: '', dir: '' }">{{ t('wwwStr.add') }}</Button>
      <Button danger :disabled="loadingDetail" @click="removeMany">{{ t('commonStr.delAll') }}</Button>
    </div>
    <PlainTable v-model:selected="selected" selectable :columns="columns" :records="records" :loading="loading">
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'dir'" class="dir-cell">
          <span class="www-dir">{{ record.dir }}</span>
          <Button size="small" @click="copy(record.dir)">{{ t('commonStr.copy') }}</Button>
        </div>
        <Button v-else-if="column.key === 'descr'" type="link" class="descr-button" @click="descrId = record.id">
          <span v-if="record.descr" class="www-descr">{{ record.descr }}</span>
          <template v-else>{{ t('commonStr.edit') }}</template>
        </Button>
        <div v-else-if="column.key === 'operation'" class="actions">
          <Button :disabled="loadingDetail" @click="clean(record.id)">{{ t('wwwStr.clean') }}</Button>
          <Button :disabled="loadingDetail" @click="edit(record.id)">{{ t('wwwStr.editOrUpdate') }}</Button>
          <Button danger :disabled="loadingDetail" @click="confirmDelete(() => remove([record.id]))">{{ t('commonStr.del') }}</Button>
        </div>
      </template>
    </PlainTable>
    <WwwFormModal v-if="editing" :initial="editing" @saved="saved" @cancel="editing = undefined" />
    <DescrModal
      v-if="descrId"
      open
      endpoint="/adminPage/www"
      :id="descrId"
      @saved="descrSaved(descrId!, $event)"
      @close="descrId = undefined"
    />
  </div>
</template>

<style scoped>
.tab-toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.dir-cell { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.www-dir { overflow-wrap: anywhere; }
.descr-button { height: auto; padding: 0; text-align: left; white-space: normal; }
.www-descr { white-space: pre-line; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
