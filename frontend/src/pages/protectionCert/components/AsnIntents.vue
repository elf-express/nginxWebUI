<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import { Alert, Button, Input, message, type TableColumnsType } from 'ant-design-vue'
import OkModal from '../../../shared/components/OkModal.vue'
import PlainTable from '../../../shared/components/PlainTable.vue'
import { confirmAction } from '../../../shared/confirm'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { addAsnIntent, fetchAsnIntents, pushAsnIntent, revokeAsnIntent } from '../api'
import { canCreateIntent, canPush, canRevokeIntent, fmtTime } from '../asnView'
import { createConfirmOnce } from '../confirmOnce'
import type { AsBlockIntentRow, AsnProfile } from '../types'
import { useRows } from '../useRows'

const props = defineProps<{
  profile: AsnProfile
  crowdsecConfigured: boolean
  superAdmin: boolean
  /** 改變時重讀 */
  version: number
}>()
const duration = defineModel<string>('duration', { required: true })

const columns: TableColumnsType = [
  { title: t('asnStr.asn'), key: 'asn', dataIndex: 'asn', width: 90 },
  { title: t('asnStr.status'), key: 'status', dataIndex: 'status', width: 100 },
  { title: t('asnStr.duration'), key: 'duration', dataIndex: 'duration', width: 90 },
  { title: t('asnStr.lastPush'), key: 'lastPushAt', width: 150 },
  { title: t('asnStr.error'), key: 'lastError' },
  { title: t('commonStr.operation'), key: 'operation', width: 260 },
]
const asRow = (record: unknown) => record as AsBlockIntentRow

const { rows, loading, loadError, reload } = useRows(fetchAsnIntents)
watch(() => props.version, reload)
onMounted(reload)

// ── 加入 ──
const addOpen = ref(false)
const asn = ref('')
const adding = ref(false)

function openAdd(): void {
  asn.value = ''
  addOpen.value = true
}

// 送出中不能關窗，否則結果回來時會關掉之後重開的視窗
function closeAdd(): void {
  if (!adding.value) addOpen.value = false
}

async function add(): Promise<void> {
  if (adding.value) return
  const value = asn.value.trim()
  if (!/^\d+$/.test(value)) {
    message.warning(t('asnStr.invalidAsn'))
    return
  }
  adding.value = true
  try {
    await addAsnIntent(value, duration.value.trim() || '24h')
    addOpen.value = false
    void reload()
  } catch (err) {
    notifyError(err)
  } finally {
    adding.value = false
  }
}

// ── 推送與撤銷：不論成敗都重讀，失敗時後端也會改狀態與錯誤 ──
/** 推送或撤銷進行中的意圖：推送結束時後端會寫回 active，同一筆不能同時撤銷 */
const busy = reactive(new Set<string>())
const once = createConfirmOnce()

async function run(id: string, action: (id: string) => Promise<void>): Promise<void> {
  if (busy.has(id)) return
  busy.add(id)
  try {
    await action(id)
    message.success(t('commonStr.success'))
  } catch (err) {
    notifyError(err)
  } finally {
    busy.delete(id)
    void reload()
  }
}

function askRevoke(id: string): void {
  confirmAction('commonStr.confirmDel', once(() => run(id, revokeAsnIntent)))
}
</script>

<template>
  <section class="asn-intents">
    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px">
      <strong>{{ t('asnStr.intents') }}</strong>
      <Input v-model:value="duration" class="asn-duration" style="width: 150px" :disabled="!superAdmin" :placeholder="t('asnStr.durationPlaceholder')" :aria-label="t('asnStr.duration')" />
      <Button v-if="superAdmin" type="primary" size="small" data-action="asn-add-intent" :disabled="!canCreateIntent(profile)" @click="openAdd">{{ t('asnStr.addIntent') }}</Button>
    </div>
    <Alert v-if="loadError" type="error" show-icon :message="t('commonStr.errorInfo')" style="margin-bottom: 8px">
      <template #action>
        <Button size="small" data-action="asn-intents-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <PlainTable :columns="columns" :records="rows" :loading="loading">
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'lastPushAt'">{{ fmtTime(asRow(record).lastPushAt) }}</template>
        <span v-else-if="column.key === 'lastError'" style="word-break: break-all">{{ asRow(record).lastError }}</span>
        <div v-else-if="column.key === 'operation' && superAdmin" style="display: flex; flex-wrap: wrap; gap: 8px">
          <Button
            size="small"
            data-action="asn-push"
            :disabled="!canPush(profile, crowdsecConfigured) || busy.has(asRow(record).id)"
            @click="run(asRow(record).id, pushAsnIntent)"
          >{{ t('asnStr.push') }}</Button>
          <Button
            size="small"
            danger
            data-action="asn-revoke"
            :disabled="!canRevokeIntent(asRow(record), crowdsecConfigured) || busy.has(asRow(record).id)"
            @click="askRevoke(asRow(record).id)"
          >{{ t('asnStr.revoke') }}</Button>
        </div>
      </template>
    </PlainTable>
    <OkModal :open="addOpen" :title="t('asnStr.addIntent')" :submitting="adding" @submit="add" @cancel="closeAdd">
      <Input v-model:value="asn" :placeholder="t('asnStr.asnTip')" :aria-label="t('asnStr.asn')" @press-enter="add" />
    </OkModal>
  </section>
</template>
