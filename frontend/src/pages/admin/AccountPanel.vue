<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, type TableColumnsType } from 'ant-design-vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import { confirmBatchDelete, confirmDelete } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import type { usePagedList } from '../../shared/list/usePagedList'
import { notifyError } from '../../shared/notify'
import { fetchDetail, fetchGroupTree, removeAdmins, type AdminDetail, type AdminForm, type AdminRow } from './api'
import { toTreeData, type AdminTreeNode } from './form'
import AdminFormModal from './AdminFormModal.vue'
import DownloadAppModal from './DownloadAppModal.vue'
import PassModal from './PassModal.vue'
import QrModal from './QrModal.vue'
import TotpTestModal from './TotpTestModal.vue'

const props = defineProps<{ list: ReturnType<typeof usePagedList<AdminRow>> }>()

type Dialog =
  | { kind: 'account'; form: AdminForm; tree: AdminTreeNode[] }
  | { kind: 'password'; admin: AdminDetail }
  | { kind: 'qr'; id: string; name: string }
  | { kind: 'test'; id: string }
  | { kind: 'download' }

const selected = ref<string[]>([])
const dialog = ref<Dialog | null>(null)
const opening = ref(false)

const columns: TableColumnsType<AdminRow> = [
  { title: t('adminStr.name'), dataIndex: 'name' },
  { title: t('adminStr.twoStep'), key: 'auth' },
  { title: t('adminStr.privateKey') + ' (' + t('adminStr.remember') + ')', key: 'key' },
  { title: t('adminStr.api'), key: 'api' },
  { title: t('adminStr.userType'), key: 'type' },
  { title: t('commonStr.operation'), key: 'operation' },
]

function readme() {
  window.open('/img/readme.pdf')
}

async function openAccount(id?: string) {
  opening.value = true
  try {
    const [groups, detail] = await Promise.all([
      fetchGroupTree(),
      id ? fetchDetail(id) : undefined,
    ])
    const form: AdminForm = detail ? {
      id: detail.admin.id,
      name: detail.admin.name,
      api: detail.admin.api,
      type: detail.admin.type,
      parentId: detail.groupIds,
    } : { id: '', name: '', api: false, type: 0, parentId: [] }
    dialog.value ??= { kind: 'account', form, tree: toTreeData(groups) }
  } catch (error) {
    notifyError(error)
  } finally {
    opening.value = false
  }
}

async function openPassword(id: string) {
  opening.value = true
  try {
    const { admin } = await fetchDetail(id)
    dialog.value ??= { kind: 'password', admin }
  } catch (error) {
    notifyError(error)
  } finally {
    opening.value = false
  }
}

function saved() {
  dialog.value = null
  void props.list.reload()
}

async function remove(ids: string[]) {
  await removeAdmins(ids)
  const removed = new Set(ids)
  const removedOnPage = props.list.records.value.filter(({ id }) => removed.has(id)).length
  await props.list.afterRemove(removedOnPage)
}

watch(props.list.records, () => { selected.value = [] })
</script>

<template>
  <section id="account-panel">
    <div class="account-actions account-toolbar">
      <Button type="primary" :disabled="opening" @click="openAccount()">{{ t('adminStr.add') }}</Button>
      <Button danger @click="confirmBatchDelete(selected, remove)">{{ t('commonStr.delAll') }}</Button>
      <Button @click="dialog = { kind: 'download' }">{{ t('adminStr.downApk') }}</Button>
      <Button @click="readme">{{ t('adminStr.readme') }}</Button>
    </div>
    <p>{{ t('adminStr.notice') }}</p>
    <div class="account-table">
      <PagedTable v-model:selected="selected" :list="list" :columns="columns" selectable>
        <template #bodyCell="{ column, record }">
          <template v-if="column.dataIndex === 'name'">{{ record.name }}</template>
          <template v-else-if="column.key === 'auth' || column.key === 'api'">
            {{ t(record[column.key] ? 'commonStr.yes' : 'commonStr.no') }}
          </template>
          <template v-else-if="column.key === 'type'">
            {{ t(record.type === 0 ? 'adminStr.adminUser' : 'adminStr.limitUser') }}
          </template>
          <template v-else-if="column.key === 'key'">
            <template v-if="record.keySet">
              <span class="totp-key">{{ t('adminStr.totpKeyHidden') }}</span>
              <div class="account-actions">
                <Button type="link" size="small" @click="dialog = { kind: 'qr', id: record.id, name: record.name }">
                  {{ t('adminStr.qr') }}
                </Button>
                <Button type="link" size="small" @click="dialog = { kind: 'test', id: record.id }">
                  {{ t('commonStr.test') }}
                </Button>
              </div>
            </template>
          </template>
          <template v-else-if="column.key === 'operation'">
            <div class="account-actions">
              <Button size="small" :disabled="opening" @click="openAccount(record.id)">{{ t('commonStr.edit') }}</Button>
              <Button size="small" :disabled="opening" @click="openPassword(record.id)">{{ t('commonStr.editPass') }}</Button>
              <Button size="small" danger @click="confirmDelete(() => remove([record.id]))">{{ t('commonStr.del') }}</Button>
            </div>
          </template>
        </template>
      </PagedTable>
    </div>
    <AdminFormModal
      v-if="dialog?.kind === 'account'"
      :initial="dialog.form"
      :tree="dialog.tree"
      @saved="saved"
      @close="dialog = null"
    />
    <PassModal v-if="dialog?.kind === 'password'" :admin="dialog.admin" @saved="saved" @close="dialog = null" />
    <QrModal v-if="dialog?.kind === 'qr'" :name="dialog.name" :id="dialog.id" @close="dialog = null" />
    <TotpTestModal v-if="dialog?.kind === 'test'" :id="dialog.id" @close="dialog = null" />
    <DownloadAppModal v-if="dialog?.kind === 'download'" @close="dialog = null" />
  </section>
</template>

<style scoped>
.account-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.account-toolbar { margin-bottom: 12px; }
.account-table { overflow-x: auto; }
.totp-key { display: block; overflow-wrap: anywhere; }
</style>
