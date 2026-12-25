<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Alert, Button, Descriptions, DescriptionsItem, Modal, Table, Tag, type TableColumnsType } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { groupLabel } from '../../shared/templates'
import { fetchDetail, type TemplateRow } from './api'
import { DEF_LABELS, isDefTag, parseDefs } from './def'

// 唯讀檢視：開窗即掛載、關窗即卸載，每次掛載只取一次明細
const props = defineProps<{ row: TemplateRow; groupI18n: Record<string, string> }>()
const emit = defineEmits<{ close: [] }>()

interface ParamView { key: number; name: string; value: string; reference: boolean }

const columns: TableColumnsType = [
  { title: t('commonStr.name'), key: 'name', width: '40%' },
  { title: t('commonStr.value'), key: 'value' },
]

const groupName = props.row.groupName?.trim() ? props.row.groupName : null
const defs = parseDefs(props.row.def)
const params = ref<ParamView[]>([])
const loading = ref(true)
const errorText = ref('')
let active = true

function defLabel(value: string): string {
  return isDefTag(value) ? t(DEF_LABELS[value]) : value
}

async function load(): Promise<void> {
  try {
    const { paramList } = await fetchDetail(props.row.id)
    if (!active) return
    // 名稱與值在資料庫裡可能是 null 或缺欄；引用列看 templateValue，不看名稱
    params.value = paramList.map((param, key) => param.templateValue
      ? { key, name: param.templateName?.trim() ? param.templateName : param.templateValue, value: '—', reference: true }
      : { key, name: param.name ?? '', value: param.value ?? '', reference: false })
  } catch (error) {
    // 登入過期由共用層轉頁，維持載入中的畫面
    if (!active || error instanceof SessionExpiredError) return
    errorText.value = (error instanceof ApiError && error.message) || t('commonStr.errorInfo')
    notifyError(error)
  }
  loading.value = false
}

onMounted(load)
onBeforeUnmount(() => { active = false })
</script>

<template>
  <Modal
    open
    :title="t('templateStr.view')"
    width="min(850px, 92vw)"
    :body-style="{ maxHeight: 'calc(100vh - 260px)', overflowY: 'auto' }"
    @cancel="emit('close')"
  >
    <Descriptions bordered size="small" :column="{ xs: 1, sm: 2 }" class="template-summary">
      <DescriptionsItem :label="t('templateStr.name')"><span class="view-text">{{ row.name }}</span></DescriptionsItem>
      <DescriptionsItem :label="t('templateStr.group')"><span class="view-text">{{ groupLabel(groupName, groupI18n) }}</span></DescriptionsItem>
      <DescriptionsItem :label="t('templateStr.def')">
        <template v-if="defs.length">
          <Tag v-for="(value, i) in defs" :key="i" color="cyan" :title="value">{{ defLabel(value) }}</Tag>
        </template>
        <span v-else class="def-none">{{ t('templateStr.defNone') }}</span>
      </DescriptionsItem>
      <DescriptionsItem :label="t('templateStr.paramCount')">{{ row.paramCount }}</DescriptionsItem>
    </Descriptions>
    <Alert v-if="errorText" type="error" show-icon :message="errorText" />
    <Table v-else size="small" table-layout="fixed" :columns="columns" :data-source="params" :loading="loading" :pagination="false" row-key="key">
      <!-- 還在載入時不能先說沒有資料 -->
      <template #emptyText><span v-if="!loading">{{ t('commonStr.noData') }}</span></template>
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">
          <span class="view-text">{{ record.name }}</span>
          <Tag v-if="record.reference" class="reference-tag">{{ t('templateStr.template') }}</Tag>
        </template>
        <span v-else class="view-text">{{ record.value }}</span>
      </template>
    </Table>
    <template #footer>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.template-summary { margin-bottom: 16px; }
.view-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.reference-tag { margin-inline-start: 8px; }
.def-none { color: #737373; }
</style>
