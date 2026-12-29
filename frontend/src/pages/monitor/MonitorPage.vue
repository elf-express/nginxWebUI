<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { Alert, Button } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { fetchShellBootstrap, type ShellBootstrap } from '../../shared/shellBootstrap'
import { fetchMonitorPageData } from './api'
import DashboardLoadFailed from './DashboardLoadFailed.vue'
import InitGuideModal from './InitGuideModal.vue'
import { systemCards } from './systemView'
import type { MonitorPageData } from './types'
import { useSystemLoad } from './useSystemLoad'

/** 儀表板分塊載入失敗：統計卡與錯誤列都看不到 */
const dashboardFailed = ref(false)

/** 與 dashboard 入口一樣動態載入，儀表板樣式才會跟著 chunk 載入（兩頁都看得到） */
const DashboardPage = defineAsyncComponent({
  loader: () => import('../dashboard/DashboardPage.vue'),
  errorComponent: DashboardLoadFailed,
  // 不重試；錯誤照舊交給 errorComponent 與 errorHandler
  onError: (_error, _retry, fail) => {
    dashboardFailed.value = true
    fail()
  },
})

const data = ref<MonitorPageData | null>(null)
const loadError = ref(false)
/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
/** 超管才能設定 nginx 路徑、操作 QPS；讀不到外框資料時當成受限帳號 */
const canManage = ref(false)
const node = ref<ShellBootstrap['node'] | null>(null)
const guideOpen = ref(false)
/** 頁面資料讀到後才輪詢；讀取失敗停在錯誤畫面、或儀表板載入失敗時不發請求 */
const { info, failed, reload } = useSystemLoad(computed(() => data.value !== null && !dashboardFailed.value))

const noticeText = computed(() => t(canManage.value ? 'monitorStr.initPending' : 'monitorStr.initPendingReadOnly'))
const nodeNote = computed(() => (node.value?.kind === 'remote' ? t('monitorStr.nodeNote', node.value.label) : ''))

async function loadShell(): Promise<void> {
  try {
    const shell = await fetchShellBootstrap()
    canManage.value = shell.admin.type === 0
    node.value = shell.node
  } catch {
    // 照常顯示，當成受限帳號、本機
  }
}

/** 讀取失敗（404、500、網路）留在原頁顯示錯誤，404 另外問是不是節點版本過舊；登入失效由 http.ts 導向登入頁 */
async function loadPage(): Promise<MonitorPageData | null> {
  try {
    return await fetchMonitorPageData()
  } catch (error) {
    if (error instanceof SessionExpiredError) return null
    if (isMissingEndpoint(error)) outdated.value = await nodeOutdatedMessage()
    loadError.value = true
    return null
  }
}

async function load(): Promise<void> {
  loadError.value = false
  outdated.value = null
  const [page] = await Promise.all([loadPage(), loadShell()])
  if (!page) return
  data.value = page
  // 每次開頁照舊再自動開
  guideOpen.value = canManage.value && !page.isInit
}

onMounted(load)
</script>

<template>
  <PageFrame title-key="menuStr.monitor" :load-error="loadError" :load-message="outdated" @reload="load">
    <template v-if="data">
      <Alert v-if="!data.isInit" class="monitor-notice" data-testid="init-notice" type="warning" show-icon>
        <template #message>{{ noticeText }}</template>
        <template v-if="canManage" #action>
          <Button size="small" type="primary" data-testid="init-open" @click="guideOpen = true">{{ t('monitorStr.init') }}</Button>
        </template>
      </Alert>
      <p v-if="nodeNote" class="monitor-node" data-testid="node-note">{{ nodeNote }}</p>
      <section id="dashboardApp" class="monitor-dashboard">
        <DashboardPage
          :can-manage="canManage"
          :heading-level="2"
          :extra-cards="systemCards(info, data.diskSummary, node?.kind === 'remote' ? node.label : '', t, failed)"
        >
          <template #below-stats>
            <Alert
              v-if="failed"
              class="system-error"
              data-testid="system-load-error"
              role="alert"
              type="error"
              show-icon
              :message="t('spaStr.loadFailed')"
            >
              <template #action>
                <Button size="small" data-testid="load-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
              </template>
            </Alert>
          </template>
        </DashboardPage>
      </section>
      <InitGuideModal
        v-if="canManage"
        :open="guideOpen"
        :nginx-exe="data.nginxExe"
        :nginx-dir="data.nginxDir"
        @close="guideOpen = false"
      />
    </template>
  </PageFrame>
</template>

<style scoped>
.monitor-notice {
  margin-bottom: 12px;
}
.monitor-dashboard {
  margin-bottom: 16px;
}
.monitor-node {
  margin: 0 0 8px;
  color: rgba(0, 0, 0, 0.65);
}
.system-error {
  margin-bottom: 12px;
}
</style>
