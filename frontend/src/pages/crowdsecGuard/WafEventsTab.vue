<script setup lang="ts">
import { computed, inject, onMounted, ref, shallowRef } from 'vue'
import { Alert, Button, InputNumber, InputSearch, Select, Space, Table, Tag, message, type CheckboxProps } from 'ant-design-vue'
import { SessionExpiredError } from '../../shared/http'
import { createCountryLabel } from '../../shared/country'
import { getLang, t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchServers, fetchWafEvents, fetchWafStatus, saveWafRetention, syncWaf, type TargetAction, type WafPage, type WafStatus } from './api'
import {
  WAF_DAYS,
  createLatest,
  formatTime,
  retentionValid,
  uniqueIps,
  wafActionColor,
  wafActionKey,
  wafCategoryKey,
  wafRuleLabel,
  wafStatusNotices,
  wafSyncMessage,
} from './view'
import WafTargetDialog from './WafTargetDialog.vue'

const countryLabel = createCountryLabel(getLang())
const lookupIp = inject<(ip: string) => void>('lookupIp', () => {})
const tuneRule = inject<(rule: string) => void>('tuneRule', () => {})
const PAGE_SIZE = 20
const servers = ref<{ id: string; name: string }[]>([])
const status = ref<WafStatus | null>(null)
/** 最近一次讀狀態的結果；null 表示還沒讀過 */
const statusOk = ref<boolean | null>(null)
const filters = ref({ serverId: '', category: '', action: '', ip: '', days: 7 })
const page = ref(1)
const loading = ref(false)
const error = ref('')
const data = ref<WafPage | null>(null)
const syncing = ref(false)
const retention = ref<number | undefined>(undefined)
const savingRetention = ref(false)
/** 只存本頁的事件 id */
const selectedRowKeys = ref<string[]>([])
const dialogOpen = ref(false)
const dialog = shallowRef<{ action: TargetAction; targets: string; trigger?: HTMLElement }>({ action: 'ban', targets: '' })

const columns = [
  { title: t('crowdsecGuardStr.wafTime'), key: 'eventTime' },
  { title: 'IP', dataIndex: 'ip', key: 'ip' },
  { title: t('crowdsecGuardStr.site'), key: 'host' },
  { title: t('crowdsecGuardStr.wafUri'), key: 'uri' },
  { title: t('crowdsecGuardStr.wafRules'), key: 'rules' },
  { title: t('crowdsecGuardStr.wafAction'), key: 'result' },
  { title: t('crowdsecGuardStr.action'), key: 'ops' },
]

const notices = computed(() => (status.value ? wafStatusNotices(status.value, t) : []))
// 讀取失敗時 status 還留著舊值（上次同步時間照常顯示），不能拿來判斷可用
const actionsReady = computed(() => statusOk.value === true && status.value?.configured === true)
const actionsUnavailable = computed(() => statusOk.value !== null && !actionsReady.value)

const selectedText = computed(() => {
  const n = selectedRowKeys.value.length
  return n === 1 ? t('crowdsecGuardStr.wafSelectedOne') : t('crowdsecGuardStr.wafSelected', n)
})
const rowSelection = computed(() => ({
  selectedRowKeys: selectedRowKeys.value,
  onChange: (keys: (string | number)[]) => { selectedRowKeys.value = keys.map(String) },
  getCheckboxProps: (record: { ip: string; eventTime: number }): CheckboxProps & { 'aria-label': string } => ({
    'aria-label': t('crowdsecGuardStr.wafSelectEvent', record.ip, formatTime(record.eventTime)),
  }),
}))

// 同 PagedTable：getCheckboxProps 只套用到資料列，表頭沿用內建的全選框再補上名稱
function vSelectPageLabel(root: HTMLElement) {
  root.querySelector('thead .ant-table-selection-column input[type=checkbox]')?.setAttribute('aria-label', t('crowdsecGuardStr.wafSelectPage'))
}

function openDialog(action: TargetAction, targets: string, e: MouseEvent) {
  dialog.value = { action, targets, trigger: e.currentTarget as HTMLElement }
  dialogOpen.value = true
}

function openSelected(action: TargetAction, e: MouseEvent) {
  const keys = new Set(selectedRowKeys.value)
  const ips = (data.value?.records ?? []).filter((r) => keys.has(r.id)).map((r) => r.ip)
  openDialog(action, uniqueIps(ips).join('\n'), e)
}

// 看不到的事件不能留在選取裡，否則會成為批次操作的對象
function keepVisibleSelection() {
  const ids = new Set(data.value?.records.map((r) => r.id))
  selectedRowKeys.value = selectedRowKeys.value.filter((id) => ids.has(id))
}

// 連續換篩選或換頁時，只採用最後一次請求的結果
const latest = createLatest()

async function load() {
  loading.value = true
  error.value = ''
  await latest(
    () => fetchWafEvents({ ...filters.value, page: page.value, limit: PAGE_SIZE }),
    (o) => {
      loading.value = false
      if (o.ok) {
        data.value = o.value
        keepVisibleSelection()
        return
      }
      data.value = null
      keepVisibleSelection()
      if (!(o.error instanceof SessionExpiredError)) {
        error.value = o.error instanceof Error && o.error.message ? o.error.message : t('commonStr.errorInfo')
      }
    },
  )
}

function search() {
  page.value = 1
  selectedRowKeys.value = []
  void load()
}

function onPage(p: number) {
  page.value = p
  selectedRowKeys.value = []
  void load()
}

// 立即同步、儲存保留天數會和前一次讀狀態重疊；另開一個，才不會和事件列互相取消
const latestStatus = createLatest()

async function loadStatus() {
  await latestStatus(fetchWafStatus, (o) => {
    statusOk.value = o.ok
    if (!o.ok) {
      notifyError(o.error)
      return
    }
    status.value = o.value
    if (retention.value === undefined) {
      retention.value = o.value.retentionDays
    }
  })
}

async function doSync() {
  syncing.value = true
  try {
    const m = wafSyncMessage(await syncWaf(), t)
    if (m.type === 'success') {
      message.success(m.text)
    } else {
      message.warning(m.text, 8)
    }
    await Promise.all([loadStatus(), load()])
  } catch (err) {
    notifyError(err)
  } finally {
    syncing.value = false
  }
}

async function doRetention() {
  const days = retention.value
  if (!retentionValid(days)) {
    message.warning(t('crowdsecGuardStr.wafRetentionInvalid'))
    return
  }
  savingRetention.value = true
  try {
    await saveWafRetention(days)
    message.success(t('crowdsecGuardStr.wafRetentionSaved', days))
    retention.value = days
    await loadStatus()
  } catch (err) {
    notifyError(err)
  } finally {
    savingRetention.value = false
  }
}

onMounted(async () => {
  try {
    servers.value = await fetchServers()
  } catch (err) {
    notifyError(err)
  }
  await Promise.all([loadStatus(), load()])
})
</script>

<template>
  <section class="waf" aria-labelledby="waf-title">
    <h2 id="waf-title" class="sub-title">{{ t('crowdsecGuardStr.tabWaf') }}</h2>
    <div class="waf-status">
      <Space>
        <span class="waf-last-sync">
          {{ status?.lastSyncAt ? t('crowdsecGuardStr.wafLastSync', formatTime(status.lastSyncAt)) : t('crowdsecGuardStr.wafNeverSynced') }}
        </span>
        <Button class="waf-sync" :loading="syncing" @click="doSync">{{ t('crowdsecGuardStr.wafSyncNow') }}</Button>
        <label for="waf-retention">{{ t('crowdsecGuardStr.wafRetention') }}</label>
        <InputNumber
          id="waf-retention"
          v-model:value="retention"
          class="waf-retention"
          :min="1"
          :max="365"
          :precision="0"
          :aria-label="t('crowdsecGuardStr.wafRetention')"
        />
        <Button class="waf-retention-save" :loading="savingRetention" @click="doRetention">{{ t('crowdsecGuardStr.wafRetentionSave') }}</Button>
      </Space>
    </div>
    <Alert v-for="n in notices" :key="n.key" :type="n.type" show-icon :message="n.text" :class="['waf-notice', `waf-notice-${n.kind}`]" />
    <div class="waf-filters">
      <Space>
        <Select v-model:value="filters.serverId" class="waf-site" :aria-label="t('crowdsecGuardStr.site')" style="min-width: 200px" @change="search">
          <Select.Option value="">{{ t('crowdsecGuardStr.allSites') }}</Select.Option>
          <Select.Option v-for="s in servers" :key="s.id" :value="s.id">{{ s.name }}</Select.Option>
        </Select>
        <Select v-model:value="filters.category" class="waf-category" :aria-label="t('crowdsecGuardStr.wafCategory')" style="min-width: 180px" @change="search">
          <Select.Option value="">{{ t('crowdsecGuardStr.wafAllCategories') }}</Select.Option>
          <Select.Option v-for="c in status?.categories ?? []" :key="c" :value="c">{{ t(wafCategoryKey(c)) }}</Select.Option>
        </Select>
        <Select v-model:value="filters.action" class="waf-action-filter" :aria-label="t('crowdsecGuardStr.wafAction')" style="min-width: 140px" @change="search">
          <Select.Option value="">{{ t('crowdsecGuardStr.wafAllActions') }}</Select.Option>
          <Select.Option value="block">{{ t('crowdsecGuardStr.wafActionBlock') }}</Select.Option>
          <Select.Option value="log">{{ t('crowdsecGuardStr.wafActionLog') }}</Select.Option>
        </Select>
        <Select v-model:value="filters.days" class="waf-days" :aria-label="t('crowdsecGuardStr.wafDays')" style="min-width: 140px" @change="search">
          <Select.Option v-for="d in WAF_DAYS" :key="d" :value="d">{{ t(`crowdsecGuardStr.wafDays_${d}`) }}</Select.Option>
        </Select>
        <InputSearch
          v-model:value="filters.ip"
          class="waf-ip"
          :placeholder="t('crowdsecGuardStr.searchIp')"
          :aria-label="t('crowdsecGuardStr.searchIp')"
          @search="search"
        />
      </Space>
    </div>
    <Alert v-if="actionsUnavailable" type="warning" show-icon :message="t('crowdsecGuardStr.wafActionsUnavailable')" class="waf-actions-unavailable" />
    <div class="waf-actions">
      <Space>
        <span v-if="selectedRowKeys.length" class="waf-selected-count">{{ selectedText }}</span>
        <Button danger class="waf-ban-selected" :disabled="!actionsReady || !selectedRowKeys.length" @click="openSelected('ban', $event)">{{ t('crowdsecGuardStr.wafBanTargets') }}</Button>
        <Button class="waf-allow-selected" :disabled="!actionsReady || !selectedRowKeys.length" @click="openSelected('allow', $event)">{{ t('crowdsecGuardStr.wafAllowTargets') }}</Button>
        <Button class="waf-paste" :disabled="!actionsReady" @click="openDialog('ban', '', $event)">{{ t('crowdsecGuardStr.wafPasteTargets') }}</Button>
      </Space>
    </div>
    <Alert v-if="error" type="error" show-icon :message="error" class="waf-error" />
    <Table
      v-else
      v-select-page-label
      class="waf-table"
      :columns="columns"
      :data-source="data?.records ?? []"
      :loading="loading"
      row-key="id"
      :row-selection="rowSelection"
      size="small"
      :pagination="{ current: page, pageSize: PAGE_SIZE, total: data?.count ?? 0, onChange: onPage }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'eventTime'">{{ formatTime(record.eventTime) }}</template>
        <template v-else-if="column.key === 'ip'">
          <div>{{ record.ip }}</div>
          <div class="waf-ip-country">{{ countryLabel(record.country) }}</div>
        </template>
        <template v-else-if="column.key === 'host'">{{ record.host || '—' }}</template>
        <template v-else-if="column.key === 'uri'">
          <span class="waf-uri" :title="record.uri">{{ record.uri || '—' }}</span>
        </template>
        <template v-else-if="column.key === 'rules'">
          <Space :size="4">
            <Tag v-for="(r, i) in record.rules" :key="i" class="waf-rule">{{ wafRuleLabel(r) }}</Tag>
          </Space>
        </template>
        <template v-else-if="column.key === 'result'">
          <Tag :color="wafActionColor(record.action)" class="waf-action" :data-action="record.action">{{ t(wafActionKey(record.action)) }}</Tag>
        </template>
        <template v-else-if="column.key === 'ops'">
          <Space :size="4">
            <Button size="small" class="waf-lookup" @click="lookupIp(record.ip)">{{ t('crowdsecGuardStr.lookupThis') }}</Button>
            <Button danger size="small" class="waf-ban-ip" :disabled="!actionsReady" @click="openDialog('ban', record.ip, $event)">{{ t('crowdsecGuardStr.wafBanIp') }}</Button>
            <Button size="small" class="waf-allow-ip" :disabled="!actionsReady" @click="openDialog('allow', record.ip, $event)">{{ t('crowdsecGuardStr.wafAllowIp') }}</Button>
          </Space>
        </template>
      </template>
      <template #expandedRowRender="{ record }">
        <dl class="waf-detail">
          <dt>{{ t('crowdsecGuardStr.wafMethod') }}</dt>
          <dd class="waf-detail-method">{{ record.method || '—' }}</dd>
          <dt>{{ t('crowdsecGuardStr.wafUri') }}</dt>
          <dd class="waf-detail-uri">{{ record.uri || '—' }}</dd>
          <dt>{{ t('crowdsecGuardStr.site') }}</dt>
          <dd>{{ record.host || '—' }}</dd>
          <dt>User-Agent</dt>
          <dd class="waf-detail-ua">{{ record.userAgent || '—' }}</dd>
          <dt>{{ t('crowdsecGuardStr.country') }}</dt>
          <dd class="waf-detail-country">{{ countryLabel(record.country) }}</dd>
          <dt>{{ t('crowdsecGuardStr.wafRules') }}</dt>
          <dd>
            <ul class="waf-detail-rules">
              <li v-for="(r, i) in record.rules" :key="i">
                <strong>{{ t('crowdsecGuardStr.wafRuleLine', wafRuleLabel(r), t(wafCategoryKey(r.category))) }}</strong>
                <span v-if="r.message"> — {{ r.message }}</span>
                <Button size="small" class="waf-tune" @click="tuneRule(r.ruleName)">{{ t('crowdsecWafStr.tuneRule') }}</Button>
              </li>
            </ul>
          </dd>
        </dl>
      </template>
    </Table>
    <WafTargetDialog v-model:open="dialogOpen" :action="dialog.action" :targets="dialog.targets" :trigger="dialog.trigger" />
  </section>
</template>

<style scoped>
.waf-status,
.waf-filters,
.waf-actions,
.waf-actions-unavailable,
.waf-notice,
.waf-error {
  margin-bottom: 8px;
}
.waf-ip {
  width: 220px;
}
.waf-ip-country {
  color: #666;
  font-size: 12px;
}
.waf-uri {
  display: inline-block;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.waf-detail {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 4px 12px;
  margin: 0;
}
.waf-detail dt {
  color: #666;
}
.waf-detail dd {
  margin: 0;
  word-break: break-all;
}
.waf-detail-rules {
  margin: 0;
  padding-left: 18px;
}
.waf-tune {
  margin-left: 8px;
}
</style>
