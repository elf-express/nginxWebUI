<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Alert, TabPane, Tabs } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { legacyUrl } from '../../shared/bootstrap'
import { t } from '../../shared/i18n'
import { isMissingEndpoint } from '../../shared/missingEndpoint'
import { fetchPageData, fetchRole } from './api'
import { TAB_KEYS, TAB_TITLE_KEYS, hashOf, tabFromHash } from './tabs'
import GeoipTab from './tabs/GeoipTab.vue'
import GeoTab from './tabs/GeoTab.vue'
import LegacyTabLink from './tabs/LegacyTabLink.vue'
import type { PageData, TabKey } from './types'

const superAdmin = ref(false)
const pageData = ref<PageData | null>(null)
const loadError = ref(false)
const activeKey = ref<TabKey>(tabFromHash(location.hash))

async function load(): Promise<void> {
  loadError.value = false
  const [role, data] = await Promise.allSettled([fetchRole(), fetchPageData()])
  if (data.status === 'rejected' && isMissingEndpoint(data.reason)) {
    window.location.replace(legacyUrl(window.location))
    return
  }
  if (role.status === 'rejected' || data.status === 'rejected') {
    loadError.value = true
    return
  }
  superAdmin.value = role.value.superAdmin === true
  pageData.value = data.value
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
onBeforeUnmount(() => removeEventListener('hashchange', onHashChange))
</script>

<template>
  <PageFrame title-key="menuStr.protectionCert" :load-error="loadError" @reload="load">
    <template v-if="pageData">
      <Alert v-if="!superAdmin" type="info" show-icon class="pc-readonly" :message="t('spaStr.readOnly')" style="margin-bottom: 12px" />
      <Tabs v-model:active-key="activeKey">
        <TabPane v-for="key in TAB_KEYS" :key="key" :tab="t(TAB_TITLE_KEYS[key])">
          <GeoipTab v-if="key === 'geoip'" :super-admin="superAdmin" :infos="pageData.geoipDbInfos" />
          <GeoTab v-else-if="key === 'geo'" :super-admin="superAdmin" />
          <LegacyTabLink v-else />
        </TabPane>
      </Tabs>
    </template>
  </PageFrame>
</template>
