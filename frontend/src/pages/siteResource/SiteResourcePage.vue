<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { TabPane, Tabs } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { t } from '../../shared/i18n'
import { usePagedList } from '../../shared/list/usePagedList'
import { fetchPageData, type PasswordRow, type WwwRow } from './api'
import PasswordTab from './PasswordTab.vue'
import { hashOf, tabFromHash, type SiteTab } from './tabs'
import WwwTab from './WwwTab.vue'

const www = ref<WwwRow[]>([])
// www 不分頁，與 password 的分頁同一支 pageData 一起回來
const list = usePagedList<PasswordRow>(async (q) => {
  const data = await fetchPageData(q)
  www.value = data.www
  return data.authFiles
})
const activeKey = ref<SiteTab>(tabFromHash(location.hash))

// 只有切換分頁籤才改 hash；翻頁、增刪不動分頁籤
watch(activeKey, (tab) => {
  history.replaceState(history.state, '', location.pathname + location.search + hashOf(tab))
})

onMounted(list.reload)
</script>

<template>
  <PageFrame title-key="menuStr.siteResource" :load-error="list.loadError.value" @reload="list.reload">
    <Tabs v-model:active-key="activeKey">
      <TabPane key="www" :tab="t('menuStr.www')">
        <WwwTab v-model:records="www" :loading="list.loading.value" @reload="list.reload" />
      </TabPane>
      <TabPane key="password" :tab="t('menuStr.password')">
        <PasswordTab :list="list" />
      </TabPane>
    </Tabs>
  </PageFrame>
</template>
