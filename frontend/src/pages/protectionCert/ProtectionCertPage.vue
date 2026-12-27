<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Alert, TabPane, Tabs } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { t } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { notifyError } from '../../shared/notify'
import { fetchPageData, fetchRole } from './api'
import { TAB_KEYS, TAB_TITLE_KEYS, hashOf, tabFromHash } from './tabs'
import AsnTab from './tabs/AsnTab.vue'
import CertTab from './tabs/CertTab.vue'
import DenyAllowTab from './tabs/DenyAllowTab.vue'
import GeoipTab from './tabs/GeoipTab.vue'
import GeoTab from './tabs/GeoTab.vue'
import type { PageData, TabKey } from './types'

const superAdmin = ref(false)
const pageData = ref<PageData | null>(null)
const loadError = ref(false)
/** 遠端節點版本過舊的提示；null 時照一般讀取失敗顯示 */
const outdated = ref<string | null>(null)
const activeKey = ref<TabKey>(tabFromHash(location.hash))

async function load(): Promise<void> {
  loadError.value = false
  outdated.value = null
  const [role, data] = await Promise.allSettled([fetchRole(), fetchPageData()])
  if (data.status === 'rejected' && isMissingEndpoint(data.reason)) {
    outdated.value = await nodeOutdatedMessage()
  }
  if (role.status === 'rejected' || data.status === 'rejected') {
    loadError.value = true
    return
  }
  superAdmin.value = role.value.superAdmin === true
  pageData.value = data.value
}

/** 名單異動後的重讀；只採用最後一次的結果 */
let latestReload = 0

// 失敗只提示並保留畫面；節點版本過舊的提示只屬於整頁載入
async function reloadPageData(): Promise<void> {
  const request = ++latestReload
  try {
    const data = await fetchPageData()
    if (request === latestReload) pageData.value = data
  } catch (err) {
    if (request === latestReload) notifyError(err)
  }
}

// 只有切換分頁籤才寫 hash：初次載入不寫，不認得的 hash 也不改；
// 網址已解析成同一分頁（例如 hashchange 到 #foo 回落 geoip）時不寫
watch(activeKey, (key) => {
  if (tabFromHash(location.hash) === key) return
  history.replaceState(history.state, '', location.pathname + location.search + hashOf(key))
})

function onHashChange(): void {
  activeKey.value = tabFromHash(location.hash)
}

onMounted(() => {
  addEventListener('hashchange', onHashChange)
  void load()
})
onBeforeUnmount(() => {
  removeEventListener('hashchange', onHashChange)
  latestReload += 1
})
</script>

<template>
  <PageFrame title-key="menuStr.protectionCert" :load-error="loadError" :load-message="outdated" @reload="load">
    <template v-if="pageData">
      <Alert v-if="!superAdmin" type="info" show-icon class="pc-readonly" :message="t('spaStr.readOnly')" style="margin-bottom: 12px" />
      <Tabs v-model:active-key="activeKey">
        <TabPane v-for="key in TAB_KEYS" :key="key" :tab="t(TAB_TITLE_KEYS[key])">
          <GeoipTab v-if="key === 'geoip'" :super-admin="superAdmin" :infos="pageData.geoipDbInfos" />
          <DenyAllowTab v-else-if="key === 'deny'" type="deny" :rows="pageData.blackList" :super-admin="superAdmin" @reload-page-data="reloadPageData" />
          <DenyAllowTab v-else-if="key === 'allow'" type="allow" :rows="pageData.whiteList" :super-admin="superAdmin" @reload-page-data="reloadPageData" />
          <GeoTab v-else-if="key === 'geo'" :super-admin="superAdmin" />
          <AsnTab v-else-if="key === 'asn'" :source-urls="pageData.asnSourceUrls" :super-admin="superAdmin" />
          <CertTab v-else :super-admin="superAdmin" />
        </TabPane>
      </Tabs>
    </template>
  </PageFrame>
</template>
