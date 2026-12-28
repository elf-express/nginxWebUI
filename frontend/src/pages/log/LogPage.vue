<script setup lang="ts">
import { computed, defineAsyncComponent, h, onMounted, ref, shallowRef, watch } from 'vue'
import { Alert, Button, Empty, Spin, TabPane, Tabs, Tag, Tooltip } from 'ant-design-vue'
import { FileTextOutlined, PlusOutlined } from '@ant-design/icons-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { confirmDelete } from '../../shared/confirm'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import type { LogTailData } from '../logTail/types'
import { downloadLog, fetchDetail, fetchLogList, removeLogs, type LogEntry } from './api'
import type { LogForm } from './form'
import LogFormModal from './LogFormModal.vue'
import { selectAfterRemove, tabLabels } from './tabs'

/** 與 logTail 入口一樣動態載入，檢視器樣式才會跟著 chunk 載入（這頁只 link log.css） */
const LogTailPage = defineAsyncComponent({
  loader: () => import('../logTail/LogTailPage.vue'),
  errorComponent: () => h(Alert, { type: 'error', showIcon: true, message: t('spaStr.loadFailed') }),
})

/** Tabs 把 aria-label 放在最外層 div，報讀軟體讀的是裡面的 tablist */
const vTablistLabel = {
  mounted: (el: HTMLElement) => el.querySelector('[role="tablist"]')?.setAttribute('aria-label', t('logStr.logTabs')),
}

/** 第一次讀到之前、讀取失敗之後都是 undefined */
const logs = shallowRef<LogEntry[]>()
const loadError = ref(false)
const activeId = ref<string>()
/** 目前檢視器最後回報的檔案狀態 */
const fileState = ref<LogTailData['state']>()
const editing = ref<LogForm>()
const loadingDetail = ref(false)
let latest = 0

const labels = computed(() => tabLabels(logs.value?.map((log) => log.path) ?? []))
const fileUnavailable = computed(() => fileState.value === 'missing' || fileState.value === 'unreadable')
/** 後端的 guid 只綁一個路徑，改了路徑也要換新的檢視器 */
const viewerKey = (log: LogEntry) => `${log.id}:${log.path}`

watch(() => {
  const active = logs.value?.find((log) => log.id === activeId.value)
  return active && viewerKey(active)
}, () => { fileState.value = undefined })

/** 讀到新清單後選 wanted 指的那筆；沒有就維持原來選的，原來的也不在了才選第一個 */
async function load(wanted?: (log: LogEntry) => boolean) {
  const request = ++latest
  loadError.value = false
  try {
    const list = await fetchLogList()
    if (request !== latest) return
    logs.value = list
    const next = (wanted && list.find(wanted)) ?? list.find((log) => log.id === activeId.value) ?? list[0]
    activeId.value = next?.id
  } catch (error) {
    if (request !== latest || error instanceof SessionExpiredError) return
    logs.value = undefined
    loadError.value = true
  }
}
onMounted(load)

function select(key: string | number) {
  activeId.value = String(key)
}

/** Tabs 只處理空白鍵與 Enter；左右鍵切換要自己補，只管焦點在分頁上的時候 */
function onTabsKeydown(event: KeyboardEvent) {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  const tab = event.target as HTMLElement
  if (!step || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || tab.getAttribute('role') !== 'tab') return
  event.preventDefault()
  const tabs = [...tab.closest('[role="tablist"]')!.querySelectorAll<HTMLElement>('[role="tab"]')]
  const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]
  next.focus()
  next.click()
}

function add() {
  editing.value = { id: '', path: '' }
}

async function edit(id: string) {
  loadingDetail.value = true
  try {
    editing.value = await fetchDetail(id)
  } catch (error) {
    notifyError(error)
  } finally {
    loadingDetail.value = false
  }
}

function saved(path: string) {
  editing.value = undefined
  void load((log) => log.path === path)
}

async function remove(id: string) {
  const next = selectAfterRemove(logs.value?.map((log) => log.id) ?? [], id)
  await removeLogs([id])
  await load((log) => log.id === next)
}
</script>

<template>
  <PageFrame title-key="menuStr.log" :load-error="loadError" @reload="load">
    <div v-if="!logs" role="status" class="log-loading">
      <Spin />
      <span>{{ t('logStr.loading') }}</span>
    </div>
    <Empty v-else-if="!logs.length" data-testid="log-empty">
      <template #description>
        <strong class="empty-line">{{ t('logStr.noLogs') }}</strong>
        <span class="empty-line">{{ t('logStr.noLogsHint') }}</span>
      </template>
      <Button type="primary" data-testid="log-add" :disabled="loadingDetail" @click="add">
        <template #icon><PlusOutlined aria-hidden="true" /></template>
        {{ t('logStr.add') }}
      </Button>
    </Empty>
    <Tabs
      v-else
      v-tablist-label
      data-testid="log-tabs"
      :active-key="activeId"
      :tab-bar-style="{ marginBottom: 0 }"
      destroy-inactive-tab-pane
      @change="select"
      @keydown="onTabsKeydown"
    >
      <TabPane v-for="(log, index) in logs" :key="log.id">
        <template #tab>
          <span :title="log.path"><FileTextOutlined aria-hidden="true" />{{ labels[index] || t('logStr.path') }}</span>
        </template>
        <div class="log-viewer">
          <LogTailPage :id="log.id" :key="viewerKey(log)" embedded @state="fileState = $event">
            <template #path-extra>
              <Tooltip v-if="log.source === 'auto'" :title="t('logStr.autoSourceHint')" :trigger="['hover', 'focus']">
                <Tag color="success" tabindex="0" data-testid="tab-source">{{ t('logStr.sourceAuto') }}</Tag>
              </Tooltip>
              <Tag v-else data-testid="tab-source">{{ t('logStr.sourceManual') }}</Tag>
            </template>
            <template #actions>
              <Button data-testid="tab-download" :disabled="fileUnavailable" @click="downloadLog(log.id)">
                {{ t('logStr.download') }}
              </Button>
              <template v-if="log.source === 'manual'">
                <Button data-testid="tab-edit" :disabled="loadingDetail" @click="edit(log.id)">{{ t('commonStr.edit') }}</Button>
                <Button danger data-testid="tab-delete" :disabled="loadingDetail" @click="confirmDelete(() => remove(log.id))">
                  {{ t('commonStr.del') }}
                </Button>
              </template>
            </template>
          </LogTailPage>
        </div>
      </TabPane>
      <template #rightExtra>
        <Button type="primary" data-testid="log-add" :disabled="loadingDetail" @click="add">
          <template #icon><PlusOutlined aria-hidden="true" /></template>
          {{ t('logStr.add') }}
        </Button>
      </template>
    </Tabs>
    <LogFormModal v-if="editing" :initial="editing" @saved="saved" @cancel="editing = undefined" />
  </PageFrame>
</template>

<style scoped>
.log-loading { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 0; }
.empty-line { display: block; }
/* 210 = 頂列 60 + 頁首 87 + 分頁列約 46 + 下內距 15；高度固定，內容才在檢視器裡捲動 */
.log-viewer {
  box-sizing: border-box;
  height: max(420px, calc(100vh - 210px));
  min-width: 0;
  overflow: hidden;
  border: 1px solid #edf0f4;
  border-top: 0;
  border-radius: 0 0 8px 8px;
}
</style>
