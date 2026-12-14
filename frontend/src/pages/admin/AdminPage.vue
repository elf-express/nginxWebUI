<script setup lang="ts">
import { onMounted, ref } from 'vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { usePagedList } from '../../shared/list/usePagedList'
import { fetchPage, type AdminPageData } from './api'
import AccountPanel from './AccountPanel.vue'
import AiSettingCard from './AiSettingCard.vue'
import BrandLogoCard from './BrandLogoCard.vue'

const brand = ref<Pick<AdminPageData, 'brandLogoSet' | 'projectName'> | null>(null)
const list = usePagedList(async query => {
  const result = await fetchPage(query)
  const { brandLogoSet, projectName } = result
  brand.value = { brandLogoSet, projectName }
  return result
})
const { loadError, reload } = list

onMounted(reload)
</script>

<template>
  <PageFrame title-key="menuStr.admin" :load-error="loadError" @reload="reload">
    <div class="admin-layout">
      <AccountPanel :list="list" />
      <div class="settings-cards">
        <BrandLogoCard :brand="brand" />
        <AiSettingCard />
      </div>
    </div>
  </PageFrame>
</template>

<style scoped>
.admin-layout { display: flex; align-items: flex-start; gap: 16px; }
#account-panel { flex: 1; min-width: 0; }
.settings-cards { display: grid; gap: 16px; width: 360px; max-width: 100%; flex-shrink: 0; }

@media (max-width: 960px) {
  .admin-layout { flex-direction: column; }
  #account-panel { width: 100%; }
}
</style>
