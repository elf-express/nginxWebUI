<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { DeleteOutlined, EditOutlined } from '@ant-design/icons-vue'
import { Alert, Button, Collapse, CollapsePanel, Switch, Tag } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import PlainTable from '../../shared/components/PlainTable.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import IconAction from '../../shared/components/IconAction.vue'
import OrderButtons from '../../shared/components/OrderButtons.vue'
import { t } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { useCanWrite } from '../../shared/useCanWrite'
import ParamFormModal from './ParamFormModal.vue'
import GuideModal from './GuideModal.vue'
import ParamPanelModal from './ParamPanelModal.vue'
import MapSection from './MapSection.vue'
import { fetchPageData, HTTP_BASE } from './api'
import { useHttpRows } from './view'
import type { HttpItem, HttpPageData } from './types'

const { canWrite, roleSettled, loadRole } = useCanWrite()
const data = ref<HttpPageData>()
const active = ref<string[]>([])
const loadError = ref(false)
/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
const formId = ref<string>()
const modal = ref<'form' | 'guide' | 'panel' | 'preview'>()
const { columns, pending, toggle, remove } = useHttpRows(load, () => data.value)
// 欄位定義和 map 表共用，參數表的操作欄另外縮成圖示按鈕的寬度
const paramColumns = columns.map((c) =>
  c.key === 'actions' ? { ...c, width: 156, customCell: () => ({ style: { paddingInline: '12px' } }) } : c,
)
const httpRow = (row: HttpItem) => ({ 'data-http-id': row.id })
const refreshing = ref(false)
let latest = 0
async function load() {
  // 不等角色：內容先顯示，回應為超管後寫入控制項才出現
  void loadRole()
  const request = ++latest
  refreshing.value = true
  try {
    const next = await fetchPageData()
    if (request !== latest) return
    const known = new Set(data.value?.groups.map((g) => g.groupName))
    active.value = next.groups
      .map((g) => g.groupName)
      .filter((key) => !known.has(key) || active.value.includes(key))
    data.value = next
    loadError.value = false
    outdated.value = null
  } catch (error) {
    if (request !== latest) return
    const text = isMissingEndpoint(error) ? await nodeOutdatedMessage() : null
    // 問主控期間可能已有較新的請求
    if (request !== latest) return
    outdated.value = text
    loadError.value = true
  } finally {
    if (request === latest) refreshing.value = false
  }
}
function edit(id?: string) {
  formId.value = id
  modal.value = 'form'
}
onMounted(load)
</script>
<template>
  <PageFrame title-key="menuStr.http" :load-error="loadError" :load-message="outdated" @reload="load">
    <template #toolbar>
      <template v-if="canWrite">
        <Button type="primary" data-action="add" @click="edit()">{{ t('httpStr.add') }}</Button>
        <Button data-action="guide" @click="modal = 'guide'">{{ t('httpStr.guide') }}</Button>
      </template>
      <Button
        data-action="panel"
        :disabled="!data || refreshing || pending.size > 0"
        @click="modal = 'panel'"
        >{{ t('serverStr.httpParm') }}</Button
      >
      <Button data-action="preview" @click="modal = 'preview'">{{ t('commonStr.preview') }}</Button>
    </template>
    <template v-if="data">
      <Alert
        v-if="roleSettled && !canWrite"
        type="info"
        show-icon
        class="conf-readonly"
        :message="t('spaStr.readOnlyConf')"
      />
      <Collapse v-model:activeKey="active">
        <CollapsePanel v-for="group in data.groups" :key="group.groupName">
          <template #header>
            <strong>{{ group.displayName }}</strong>
            <Tag class="group-count">{{ group.items.length }}</Tag>
            <Tag v-if="group.moduleNote" class="group-module" color="orange">{{ group.moduleNote }}</Tag>
            <span class="group-desc">{{ group.description }}</span>
          </template>
          <PlainTable
            :columns="paramColumns"
            :records="group.items"
            :custom-row="httpRow"
            table-layout="fixed"
            :scroll="{ x: 760 }"
          >
            <template #bodyCell="{ column, record }">
              <span v-if="column.key === 'name'" class="literal">{{ record.name }}</span>
              <span v-else-if="column.key === 'value'" class="literal">{{ record.value ?? '' }}</span>
              <Switch
                v-else-if="column.key === 'status'"
                :aria-label="t('serverStr.status')"
                :checked="pending.get(record.id) ?? record.enable"
                :disabled="!canWrite || pending.has(record.id)"
                :checked-children="t('commonStr.open')"
                :un-checked-children="t('commonStr.close')"
                @change="toggle(record.id, !!$event)"
              />
              <div v-else class="actions">
                <template v-if="canWrite">
                  <IconAction
                    :icon="EditOutlined"
                    :label="t('commonStr.edit')"
                    data-action="edit"
                    @click="edit(record.id)"
                  />
                  <IconAction
                    :icon="DeleteOutlined"
                    :label="t('commonStr.del')"
                    data-action="del"
                    danger
                    @click="remove(record.id)"
                  />
                  <OrderButtons icon :id="record.id" :endpoint="HTTP_BASE" :up-count="-1" @moved="load" />
                </template>
              </div>
            </template>
          </PlainTable>
        </CollapsePanel>
      </Collapse>
      <MapSection :maps="data.maps" :can-write="canWrite" @changed="load" />
      <ParamPanelModal
        :data="data"
        :open="modal === 'panel'"
        :can-write="canWrite"
        @saved="load"
        @close="modal = undefined"
      />
    </template>
    <ParamFormModal :id="formId" :open="modal === 'form'" @saved="load" @close="modal = undefined" />
    <GuideModal :open="modal === 'guide'" @saved="load" @close="modal = undefined" />
    <PreviewModal type="http" :open="modal === 'preview'" @close="modal = undefined" />
  </PageFrame>
</template>
<style scoped>
.conf-readonly {
  margin-bottom: 12px;
}
.group-count {
  margin-left: 8px;
}
.group-desc {
  color: #52514E;
}
.literal {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 4px;
}
</style>
