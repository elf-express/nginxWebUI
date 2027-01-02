<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { usePagedList } from '../../shared/list/usePagedList'
import { fetchPage, type AdminPageData } from './api'
import AccountPanel from './AccountPanel.vue'
import AiSettingCard from './AiSettingCard.vue'
import BrandLogoCard from './BrandLogoCard.vue'
import SmtpSettingCard from './SmtpSettingCard.vue'

const brand = ref<Pick<AdminPageData, 'brandLogoSet' | 'projectName'> | null>(null)
const list = usePagedList(async query => {
  const result = await fetchPage(query)
  const { brandLogoSet, projectName } = result
  brand.value = { brandLogoSet, projectName }
  return result
})
const { loadError, reload } = list

/** 從其他頁的「前往 SMTP 設定」過來：只移一次，之後重新整理列表不再搶焦點 */
let toSmtpCard = window.location.hash === '#smtp-card'

async function load() {
  await reload()
  if (!toSmtpCard || loadError.value) return
  toSmtpCard = false
  // 等帳號列表畫好再捲，窄螢幕時它排在卡片上面
  await nextTick()
  const card = document.getElementById('smtp-card')
  if (!card || card.contains(document.activeElement)) return
  card.scrollIntoView()
  card.focus({ preventScroll: true })
}

onMounted(load)
</script>

<template>
  <PageFrame title-key="menuStr.admin" :load-error="loadError" @reload="load">
    <div class="admin-layout">
      <AccountPanel :list="list" />
      <div class="settings-cards">
        <SmtpSettingCard />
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
