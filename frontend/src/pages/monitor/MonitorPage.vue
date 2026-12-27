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
import NetChart from './NetChart.vue'
import SystemCard from './SystemCard.vue'
import type { MonitorPageData } from './types'

/** 與 dashboard 入口一樣動態載入，儀表板樣式才會跟著 chunk 載入（兩頁都看得到） */
const DashboardPage = defineAsyncComponent({
  loader: () => import('../dashboard/DashboardPage.vue'),
  errorComponent: DashboardLoadFailed,
})

const data = ref<MonitorPageData | null>(null)
const loadError = ref(false)
/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
/** 超管才能設定 nginx 路徑、操作 QPS；讀不到外框資料時當成受限帳號 */
const canManage = ref(false)
const node = ref<ShellBootstrap['node'] | null>(null)
const guideOpen = ref(false)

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
      <section id="dashboardApp" class="monitor-dashboard">
        <DashboardPage :can-manage="canManage" :heading-level="2" />
      </section>
      <p v-if="nodeNote" class="monitor-node" data-testid="node-note">{{ nodeNote }}</p>
      <div class="monitor-grid" data-testid="monitor-grid">
        <SystemCard :disks="data.disks" />
        <NetChart />
      </div>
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
.monitor-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}
@media (min-width: 992px) {
  .monitor-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
}
</style>
