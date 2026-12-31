<script setup lang="ts">
import { computed, inject, onMounted, ref, shallowRef } from 'vue'
import { Alert, Button, InputNumber, InputSearch, Select, Space, Spin, Table, Tag, message, type CheckboxProps } from 'ant-design-vue'
import { SessionExpiredError } from '../../shared/http'
import { createCountryLabel } from '../../shared/country'
import { getLang, t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import WafAutoBanPanel from './WafAutoBanPanel.vue'
import { fetchServers, fetchWafEvents, fetchWafStatus, saveWafRetention, syncWaf, type TargetAction, type WafEventRule, type WafPage, type WafStatus } from './api'
import {
  WAF_DAYS,
  createLatest,
  formatMinute,
  formatTime,
  retentionValid,
  uniqueIps,
  wafActionColor,
  wafActionKey,
  wafCategoryKey,
  wafHintHelpKey,
  wafHintKey,
  wafRuleLabel,
  wafStatusNotices,
  wafSyncMessage,
} from './view'
import { plainCategory, plainRule } from './wafPlain'
import WafTargetDialog from './WafTargetDialog.vue'
import WafWebhookDialog from './WafWebhookDialog.vue'

const countryLabel = createCountryLabel(getLang())
const lookupIp = inject<(ip: string) => void>('lookupIp', () => {})
const tuneRule = inject<(rule: string) => void>('tuneRule', () => {})
const PAGE_SIZE = 20
// 設計稿的表格最小寬度（px）；畫面放不下全部欄位時改成橫向捲動
const TABLE_MIN_WIDTH = 1050
/** 處理提示標籤的顏色；沒列到的（只記錄）用預設灰色 */
const HINT_COLORS = new Map([
  ['suggestBan', 'warning'],
  ['falsePositive', 'purple'],
  ['alreadyBanned', 'blue'],
  ['noAction', 'success'],
])
const servers = ref<{ id: string; name: string }[]>([])
const status = ref<WafStatus | null>(null)
/** 最近一次讀狀態的結果；null 表示還沒讀過 */
const statusOk = ref<boolean | null>(null)
const filters = ref({ serverId: '', category: '', action: '', ip: '', days: 7 })
const page = ref(1)
// 進分頁就算載入中：事件請求要等站台清單回來才送出，這段時間不能先顯示「沒有事件」
const loading = ref(true)
const error = ref('')
// 只有按「重試」後載入成功才為 true，給讀屏宣布用
const recovered = ref(false)
// 最外層不要加 tabindex：WafTargetDialog 關閉後會把焦點還給最近的可聚焦容器，要的是外層的分頁面板
const rootRef = ref<HTMLElement | null>(null)
const data = ref<WafPage | null>(null)
const syncing = ref(false)
const retention = ref<number | undefined>(undefined)
const savingRetention = ref(false)
const autoBanOpen = ref(false)
/** 只存本頁的事件 id */
const selectedRowKeys = ref<string[]>([])
const dialogOpen = ref(false)
const dialog = shallowRef<{ action: TargetAction; targets: string; trigger?: HTMLElement }>({ action: 'ban', targets: '' })
const webhookOpen = ref(false)

const columns = [
  { title: t('crowdsecGuardStr.wafTime'), key: 'eventTime' },
  { title: 'IP', dataIndex: 'ip', key: 'ip' },
  { title: t('crowdsecGuardStr.site'), key: 'host' },
  { title: t('crowdsecGuardStr.wafUri'), key: 'uri' },
  { title: t('crowdsecGuardStr.wafRules'), key: 'rules' },
  { title: t('crowdsecGuardStr.wafExplanation'), key: 'explanation' },
  { title: t('crowdsecGuardStr.wafAction'), key: 'result' },
  { title: t('crowdsecGuardStr.wafHandling'), key: 'handling' },
  { title: t('crowdsecGuardStr.action'), key: 'ops' },
]

const notices = computed(() => (status.value ? wafStatusNotices(status.value, t) : []))
/** 每筆事件「發生什麼事」欄的名稱與解釋，以事件 id 查 */
const explanations = computed(() => new Map((data.value?.records ?? []).map((e) => [e.id, explanationOf(e.rules)])))
// 重新載入時表格留在畫面上，轉圈下方附載入文字
const tableLoading = computed(() => ({ spinning: loading.value, tip: t('crowdsecGuardStr.wafListLoading') }))
const tableLocale = { emptyText: t('crowdsecGuardStr.wafListEmpty') }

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
  // 名稱裡的時間和時間欄一樣只到分鐘
  getCheckboxProps: (record: { ip: string; eventTime: number }): CheckboxProps & { 'aria-label': string } => ({
    'aria-label': t('crowdsecGuardStr.wafSelectEvent', record.ip, formatMinute(record.eventTime)),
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

/** 一條命中規則的白話名稱與一句說明；舊版回應沒有 product、cves，用通用句 */
function plainEventRule(r: WafEventRule): { title: string; text: string } {
  return plainRule({ id: r.ruleName, source: r.ruleSource, category: r.category, product: r.product ?? null, cves: r.cves ?? [] }, t, getLang())
}

/** 用第一條規則的類別說明事件；類別不在 13 類內時改用規則的備援文案，沒有規則時只有一句說明 */
function explanationOf(rules: WafEventRule[]): { name: string; help: string } {
  if (rules.length === 0) {
    return { name: '', help: t('crowdsecWafStr.plainNoRule') }
  }
  const category = plainCategory(rules[0].category, t)
  if (category) {
    return category
  }
  const rule = plainEventRule(rules[0])
  return { name: rule.title, help: rule.text }
}

/** 展開區每條規則的名稱、類別說明與一句說明；類別不在 13 類內，或類別說明和一句說明相同時，沒有類別說明 */
function ruleDetails(rules: WafEventRule[]) {
  return rules.map((rule) => {
    const { title, text } = plainEventRule(rule)
    const help = plainCategory(rule.category, t)?.help
    return { rule, title, text, help: help === text ? undefined : help }
  })
}

/** 事件的處理提示代碼；後端沒有明確說算得出來、或沒給代碼時是 null（無法判斷） */
function knownHints(hints: string[] | undefined): string[] | null {
  return data.value?.hintsKnown === true ? (hints ?? null) : null
}

/** 第一條以外還有幾條規則 */
function moreRulesText(count: number): string {
  return count === 1 ? t('crowdsecGuardStr.wafMoreRuleOne') : t('crowdsecGuardStr.wafMoreRules', count)
}

/** 載入事件，回傳是否成功；被後來的請求取代時算沒有成功 */
async function load(): Promise<boolean> {
  loading.value = true
  error.value = ''
  recovered.value = false
  let ok = false
  await latest(
    () => fetchWafEvents({ ...filters.value, page: page.value, limit: PAGE_SIZE }),
    (o) => {
      loading.value = false
      if (o.ok) {
        data.value = o.value
        ok = true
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
  return ok
}

async function retry() {
  // 重試鈕會跟著錯誤區消失，先把鍵盤焦點移到外層的分頁面板，才不會掉回 body
  rootRef.value?.closest<HTMLElement>('[tabindex]')?.focus({ preventScroll: true })
  if (await load()) {
    recovered.value = true
  }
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
  <section ref="rootRef" class="waf" aria-labelledby="waf-title">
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
        <Button class="waf-webhook-open" @click="webhookOpen = true">{{ t('crowdsecGuardStr.wafWebhookSettings') }}</Button>
      </Space>
    </div>
    <Alert v-for="n in notices" :key="n.key" :type="n.type" show-icon :message="n.text" :class="['waf-notice', `waf-notice-${n.kind}`]" />
    <Alert v-if="data?.banStatusKnown === false" role="status" type="info" show-icon class="waf-notice waf-notice-ban-unknown"
      :message="t('crowdsecGuardStr.wafBanStatusUnknown')" />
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
        <Button class="waf-auto-ban" @click="autoBanOpen = true">{{ t('crowdsecGuardStr.wafAutoBanSettings') }}</Button>
      </Space>
    </div>
    <WafAutoBanPanel v-model:open="autoBanOpen" />
    <div class="waf-live" aria-live="polite">{{ recovered ? t('crowdsecGuardStr.wafListRecovered') : '' }}</div>
    <Alert v-if="actionsUnavailable" type="warning" show-icon :message="t('crowdsecGuardStr.wafActionsUnavailable')" class="waf-actions-unavailable" />
    <div class="waf-actions">
      <Space>
        <span v-if="selectedRowKeys.length" class="waf-selected-count">{{ selectedText }}</span>
        <Button danger class="waf-ban-selected" :disabled="!actionsReady || !selectedRowKeys.length" @click="openSelected('ban', $event)">{{ t('crowdsecGuardStr.wafBanTargets') }}</Button>
        <Button class="waf-allow-selected" :disabled="!actionsReady || !selectedRowKeys.length" @click="openSelected('allow', $event)">{{ t('crowdsecGuardStr.wafAllowTargets') }}</Button>
        <Button class="waf-paste" :disabled="!actionsReady" @click="openDialog('ban', '', $event)">{{ t('crowdsecGuardStr.wafPasteTargets') }}</Button>
      </Space>
    </div>
    <Alert v-if="error" type="error" show-icon class="waf-error" :message="t('crowdsecGuardStr.wafListError')" :description="error">
      <template #action>
        <Button html-type="button" class="waf-retry" @click="retry">{{ t('commonStr.wafRetry') }}</Button>
      </template>
    </Alert>
    <Table
      v-else-if="data"
      v-select-page-label
      class="waf-table"
      :columns="columns"
      :data-source="data.records"
      :loading="tableLoading"
      :locale="tableLocale"
      row-key="id"
      :row-selection="rowSelection"
      size="small"
      :scroll="{ x: TABLE_MIN_WIDTH }"
      :pagination="{ current: page, pageSize: PAGE_SIZE, total: data.count, onChange: onPage }"
    >
      <!-- 樣式沿用 ant 的 class，只把讀屏名稱換成帶 IP 與時間；v-if 是因為 ant 把插槽參數宣告成可能沒有 -->
      <template #expandIcon="icon">
        <button v-if="icon" type="button" :class="[
          `${icon.prefixCls}-row-expand-icon`,
          `${icon.prefixCls}-row-expand-icon-${icon.expanded ? 'expanded' : 'collapsed'}`,
        ]" :aria-expanded="icon.expanded"
          :aria-label="t(icon.expanded ? 'crowdsecGuardStr.wafCollapseEvent' : 'crowdsecGuardStr.wafExpandEvent', icon.record.ip, formatMinute(icon.record.eventTime))"
          @click.stop="icon.onExpand(icon.record, $event)" />
      </template>
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'eventTime'">
          <span class="waf-time">{{ formatMinute(record.eventTime) }}</span>
        </template>
        <template v-else-if="column.key === 'ip'">
          <div>{{ record.ip }}</div>
          <div class="waf-ip-country">{{ countryLabel(record.country) }}</div>
        </template>
        <template v-else-if="column.key === 'host'">{{ record.host || '—' }}</template>
        <template v-else-if="column.key === 'uri'">
          <span class="waf-uri" :title="record.uri">{{ record.uri || '—' }}</span>
        </template>
        <template v-else-if="column.key === 'rules'">
          <Space v-if="record.rules.length > 0" :size="4">
            <Tag class="waf-rule">{{ wafRuleLabel(record.rules[0]) }}</Tag>
            <Tag v-if="record.rules.length > 1" class="waf-rule-more">{{ moreRulesText(record.rules.length - 1) }}</Tag>
          </Space>
          <template v-else>—</template>
        </template>
        <template v-else-if="column.key === 'explanation'">
          <div class="waf-explain">
            <div v-if="explanations.get(record.id)?.name" class="waf-explain-name">{{ explanations.get(record.id)?.name }}</div>
            <div class="waf-explain-help">{{ explanations.get(record.id)?.help }}</div>
          </div>
        </template>
        <template v-else-if="column.key === 'result'">
          <Tag :color="wafActionColor(record.action)" class="waf-action" :data-action="record.action">{{ t(wafActionKey(record.action)) }}</Tag>
        </template>
        <template v-else-if="column.key === 'handling'">
          <Space v-if="knownHints(record.hints)?.length" :size="4">
            <Tag v-for="h in knownHints(record.hints)" :key="h" :color="HINT_COLORS.get(h)" class="waf-hint" :data-hint="h">{{ t(wafHintKey(h)) }}</Tag>
          </Space>
          <span v-else-if="!knownHints(record.hints)" class="waf-hint-unknown">{{ t('crowdsecGuardStr.wafHandlingUnknown') }}</span>
          <template v-else>—</template>
        </template>
        <template v-else-if="column.key === 'ops'">
          <Space :size="4">
            <Button size="small" class="waf-lookup" :aria-label="`${t('crowdsecGuardStr.wafLookupIp')} ${record.ip}`" @click="lookupIp(record.ip)">
              {{ t('crowdsecGuardStr.wafLookupIp') }}
            </Button>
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
          <dt>{{ t('crowdsecGuardStr.wafHandling') }}</dt>
          <dd>
            <ul v-if="knownHints(record.hints)?.length" class="waf-detail-hints">
              <li v-for="h in knownHints(record.hints)" :key="h">
                <Tag :color="HINT_COLORS.get(h)">{{ t(wafHintKey(h)) }}</Tag>
                <span class="waf-hint-help">{{ t(wafHintHelpKey(h)) }}</span>
              </li>
            </ul>
            <span v-else-if="!knownHints(record.hints)" class="waf-detail-hint-unknown">{{ t('crowdsecGuardStr.wafHandlingUnknown') }}</span>
            <template v-else>—</template>
          </dd>
          <dt>{{ t('crowdsecGuardStr.wafRules') }}</dt>
          <dd>
            <ul v-if="record.rules.length > 0" class="waf-detail-rules">
              <li v-for="(d, i) in ruleDetails(record.rules)" :key="i">
                <div class="waf-rule-title">{{ d.title }}</div>
                <div v-if="d.help" class="waf-rule-help">{{ d.help }}</div>
                <div class="waf-rule-text">{{ d.text }}</div>
                <details class="waf-rule-original">
                  <summary :aria-label="t('crowdsecWafStr.originalEnglishRule', wafRuleLabel(d.rule))">{{ t('crowdsecWafStr.originalEnglish') }}</summary>
                  <dl v-if="d.rule.message?.trim()">
                    <dt>{{ t('crowdsecWafStr.originalMessage') }}</dt>
                    <dd lang="en">{{ d.rule.message }}</dd>
                  </dl>
                  <p v-else>{{ t('crowdsecWafStr.originalMissing') }}</p>
                </details>
                <Button size="small" class="waf-tune" @click="tuneRule(d.rule.ruleName)">{{ t('crowdsecWafStr.tuneRule') }}</Button>
              </li>
            </ul>
            <template v-else>{{ t('crowdsecWafStr.plainNoRule') }}</template>
          </dd>
        </dl>
      </template>
    </Table>
    <div v-else-if="loading" class="waf-loading" aria-busy="true">
      <Spin size="small" />
      <span role="status">{{ t('crowdsecGuardStr.wafListLoading') }}</span>
    </div>
    <WafTargetDialog v-model:open="dialogOpen" :action="dialog.action" :targets="dialog.targets" :trigger="dialog.trigger" @applied="load()" />
    <WafWebhookDialog v-model:open="webhookOpen" />
  </section>
</template>

<style scoped>
/* 重試後焦點在外層的分頁面板，ant-design-vue 拿掉了面板的外框；鍵盤操作時改畫在這裡 */
[role='tabpanel']:focus-visible > .waf {
  outline: 2px solid #C6613F;
  outline-offset: -2px;
}
/* 只給讀屏念，畫面上由事件表格出現表示已載入 */
.waf-live {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.waf-loading {
  display: flex;
  align-items: center;
  gap: 8px;
}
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
  color: #52514E;
  font-size: 12px;
}
.waf-time {
  white-space: nowrap;
}
.waf-explain {
  min-width: 160px;
}
.waf-explain-name {
  font-weight: 500;
}
.waf-explain-help {
  color: #52514E;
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
  color: #52514E;
}
.waf-detail dd {
  margin: 0;
  word-break: break-all;
}
.waf-detail-hints,
.waf-detail-rules {
  margin: 0;
  padding: 0;
  list-style: none;
  /* 外層的 break-all 是給網址用的，說明文字照一般斷行 */
  word-break: normal;
  overflow-wrap: anywhere;
}
.waf-detail-hints li + li {
  margin-top: 4px;
}
.waf-detail-rules li {
  padding-bottom: 8px;
}
.waf-detail-rules li + li {
  padding-top: 8px;
  border-top: 1px solid #EDEAE1;
}
.waf-rule-title {
  font-weight: 500;
}
.waf-rule-help,
.waf-rule-text {
  color: #52514E;
}
.waf-rule-original {
  margin-top: 4px;
}
.waf-rule-original summary {
  width: fit-content;
  color: #52514E;
  cursor: pointer;
}
.waf-rule-original dl,
.waf-rule-original p {
  margin: 4px 0 0;
}
.waf-detail .waf-rule-original dt {
  color: #52514E;
}
.waf-detail .waf-rule-original dd {
  margin: 0 0 4px;
  word-break: normal;
}
.waf-tune {
  margin-top: 4px;
}
</style>
