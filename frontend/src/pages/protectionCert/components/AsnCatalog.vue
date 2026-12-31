<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Alert, Button, Input, Select, Table, message, type TableColumnsType } from 'ant-design-vue'
import { confirmAction } from '../../../shared/confirm'
import { SessionExpiredError } from '../../../shared/http'
import { t } from '../../../shared/i18n'
import { usePagedList } from '../../../shared/list/usePagedList'
import { notifyError } from '../../../shared/notify'
import { addAsnIntent, fetchAsnCatalog, fetchAsnSyncStatus, startAsnSync, suggestAsnCandidates } from '../api'
import { createSyncPoller } from '../asnSync'
import { CATALOG_CATEGORIES, canCreateIntent, canSuggest, fmtTime, totalPages } from '../asnView'
import { createConfirmOnce } from '../confirmOnce'
import type { AsMetaRow, AsnProfile, AsnSyncStatus } from '../types'

const props = defineProps<{ profile: AsnProfile; duration: string; superAdmin: boolean }>()
const emit = defineEmits<{ 'intents-changed': [] }>()

const columns: TableColumnsType = [
  { title: t('asnStr.asn'), key: 'asn', dataIndex: 'asn', width: 90 },
  { title: t('asnStr.handle'), key: 'handle', dataIndex: 'handle', width: 140 },
  { title: t('asnStr.description'), key: 'description', dataIndex: 'description' },
  { title: t('asnStr.country'), key: 'countryCode', dataIndex: 'countryCode', width: 80 },
  { title: t('asnStr.category'), key: 'category', dataIndex: 'category', width: 140 },
  { title: t('commonStr.operation'), key: 'operation', width: 150 },
]
const categoryOptions = [
  { value: '', label: t('asnStr.allCategories') },
  ...CATALOG_CATEGORIES.map((value) => ({ value, label: value })),
]

// ── 搜尋與分頁 ──
const keyword = ref('')
const category = ref('')
const country = ref('')
/** 最後一次按搜尋的條件；翻頁與重讀都用它，不受還沒送出的輸入影響 */
let applied = { q: '', category: '', countryCode: '' }
const list = usePagedList<AsMetaRow>(({ curr }) => fetchAsnCatalog({ curr, ...applied }))
const { records, count, curr, limit, loading, loadError: listError } = list
const pages = computed(() => totalPages(count.value, limit.value))
// 讀取中或讀取失敗時，畫面上的頁碼不屬於目前的條件
const pagingLocked = computed(() => loading.value || listError.value)

function search(): void {
  applied = { q: keyword.value.trim(), category: category.value, countryCode: country.value.trim().toUpperCase() }
  void list.goto(1)
}

// ── 同步狀態 ──
const status = ref<AsnSyncStatus | null>(null)
const statusError = ref(false)
const starting = ref(false)
/** 已啟動同步但還沒看到結束：同步可能在第一次輪詢前就結束 */
let awaiting = false
let statusRequest = 0
let poller = newPoller()

const syncing = computed(() => !statusError.value && status.value?.syncing === true)
const statusText = computed(() => {
  const now = status.value
  if (!now || statusError.value) return ''
  if (now.syncing) return t('asnStr.syncing', now.processed)
  if (now.lastSyncError) return t('asnStr.syncFailed', now.lastSyncError)
  if (now.lastSyncAt) return t('asnStr.lastSync', fmtTime(now.lastSyncAt), now.total)
  return t('asnStr.neverSynced')
})
const statusFailed = computed(() => !syncing.value && !!status.value?.lastSyncError)
const neverSynced = computed(() => {
  const now = status.value
  return now !== null && !now.syncing && !now.lastSyncAt && !now.total
})

function newPoller() {
  return createSyncPoller(readStatus, onStatus)
}

async function readStatus(): Promise<AsnSyncStatus> {
  const request = ++statusRequest
  try {
    return await fetchAsnSyncStatus()
  } catch (err) {
    if (request === statusRequest) statusError.value = !(err instanceof SessionExpiredError)
    throw err
  }
}

function onStatus(now: AsnSyncStatus, prev: AsnSyncStatus | null): void {
  status.value = now
  statusError.value = false
  if (now.syncing) {
    // 同步是分批寫入的：第一次同步時讓已寫入的資料先出現（同舊頁）
    if (prev && !prev.total && now.total) void list.reload()
  } else if (prev?.syncing || awaiting) {
    awaiting = false
    if (!now.lastSyncError) message.success(t('asnStr.syncDone'))
    void list.reload()
  }
}

async function sync(): Promise<void> {
  if (starting.value) return
  starting.value = true
  try {
    await startAsnSync()
    awaiting = true
    message.success(t('asnStr.syncStarted'))
  } catch (err) {
    notifyError(err)
  }
  // 失敗也重讀：可能是已有同步在跑，接著追它的進度（同舊頁）
  try {
    await poller.refresh()
  } finally {
    starting.value = false
  }
}

function stopPolling(): void {
  statusRequest += 1
  poller.stop()
}

// 從 bfcache 回來時頁面狀態還在，但 pagehide 已停止輪詢，要重新接上
function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return
  if (status.value?.syncing) awaiting = true
  stopPolling()
  poller = newPoller()
  void poller.refresh()
}

function reload(): void {
  if (listError.value) void list.reload()
  if (statusError.value) void poller.refresh()
}

// ── 加入意圖與產生候選 ──
const adding = reactive(new Set<string>())
const suggesting = ref(false)
const once = createConfirmOnce()

async function addIntent(asn: string): Promise<void> {
  if (adding.has(asn)) return
  adding.add(asn)
  try {
    await addAsnIntent(asn, props.duration.trim() || '24h')
    message.success(t('commonStr.success'))
    emit('intents-changed')
  } catch (err) {
    notifyError(err)
  } finally {
    adding.delete(asn)
  }
}

function askSuggest(): void {
  confirmAction('asnStr.suggestConfirm', once(suggest))
}

async function suggest(): Promise<void> {
  suggesting.value = true
  try {
    const result = await suggestAsnCandidates()
    const added = t('asnStr.suggestAdded', result.added)
    message.success(result.capped ? `${added} ${t('asnStr.suggestCapped')}` : added)
    emit('intents-changed')
  } finally {
    suggesting.value = false
  }
}

onMounted(() => {
  addEventListener('pagehide', stopPolling)
  addEventListener('pageshow', onPageShow)
  void list.goto(1)
  void poller.refresh()
})
onBeforeUnmount(() => {
  removeEventListener('pagehide', stopPolling)
  removeEventListener('pageshow', onPageShow)
  stopPolling()
})
</script>

<template>
  <section class="asn-catalog">
    <div class="asn-row">
      <strong>{{ t('asnStr.catalog') }}</strong>
      <Button v-if="superAdmin" type="primary" size="small" data-action="asn-sync" :disabled="starting || syncing" @click="sync">{{ t('asnStr.syncMeta') }}</Button>
      <span role="status" aria-live="polite" :class="statusFailed ? 'asn-status-failed' : 'asn-status'">{{ statusText }}</span>
      <Button v-if="superAdmin && canSuggest(profile)" size="small" data-action="asn-suggest" :disabled="suggesting" @click="askSuggest">{{ t('asnStr.suggestHosting') }}</Button>
    </div>
    <Alert v-if="listError || statusError" type="error" show-icon :message="t('commonStr.errorInfo')" style="margin-bottom: 8px">
      <template #action>
        <Button size="small" data-action="asn-catalog-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <div class="asn-row">
      <Input v-model:value="keyword" class="asn-keyword" style="width: 240px" :placeholder="t('asnStr.searchPlaceholder')" :aria-label="t('asnStr.searchPlaceholder')" @press-enter="search" />
      <Select v-model:value="category" class="asn-category" style="width: 190px" :options="categoryOptions" :aria-label="t('asnStr.category')" />
      <Input v-model:value="country" class="asn-country" style="width: 170px" :maxlength="2" :placeholder="t('asnStr.countryPlaceholder')" :aria-label="t('asnStr.country')" @press-enter="search" />
      <Button data-action="asn-search" @click="search">{{ t('commonStr.search') }}</Button>
    </div>
    <Table :columns="columns" :data-source="records" :loading="loading" :pagination="false" row-key="asn" size="small">
      <template #emptyText>{{ neverSynced ? t('asnStr.neverSynced') : '--' }}</template>
      <template #bodyCell="{ column, record }">
        <Button
          v-if="column.key === 'operation' && superAdmin"
          size="small"
          data-action="asn-add-row"
          :disabled="!canCreateIntent(profile) || adding.has(record.asn)"
          @click="addIntent(record.asn)"
        >{{ t('asnStr.addIntent') }}</Button>
      </template>
    </Table>
    <div class="asn-row" style="margin-top: 8px">
      <Button size="small" data-action="asn-prev" :disabled="pagingLocked || curr <= 1" @click="list.goto(curr - 1)">{{ t('asnStr.prevPage') }}</Button>
      <span class="asn-page-info">{{ t('asnStr.pageInfo', curr, pages, count) }}</span>
      <Button size="small" data-action="asn-next" :disabled="pagingLocked || curr >= pages" @click="list.goto(curr + 1)">{{ t('asnStr.nextPage') }}</Button>
    </div>
  </section>
</template>

<style scoped>
.asn-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.asn-status { color: #52514E; }
.asn-status-failed { color: #C73E3E; }
</style>
