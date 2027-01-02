<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Button, Dropdown, Menu, MenuItem, MenuItemGroup, Tooltip, message, theme } from 'ant-design-vue'
import { CloudServerOutlined, CommentOutlined, DesktopOutlined, MenuFoldOutlined, MoreOutlined } from '@ant-design/icons-vue'
import LanguageDialog from '../shared/components/LanguageDialog.vue'
import { flagOf } from '../shared/components/languageDialog'
import { confirmAction } from '../shared/confirm'
import { ApiError } from '../shared/http'
import { t } from './i18n'
import { loadGeoipBadges, loadNginxInfo, logout } from './api'
import { runHeaderAction, type HeaderAction } from './actions'
import HelpDialog from './HelpDialog.vue'
import NginxModulesModal from './NginxModulesModal.vue'
import UpgradeDialog from './UpgradeDialog.vue'
import { useUpgradeJob } from './upgradeJob'
import type { GeoipBadge, ShellData } from './types'

const props = defineProps<{ data: ShellData; compact: boolean; leftOpen: boolean; rightOpen: boolean }>()
const emit = defineEmits<{ toggleLeft: []; toggleRight: [] }>()
const nginx = ref<{ version: string; modules: string[] } | null>(null)
const error = ref(false)
const geoip = ref<GeoipBadge[]>([])
const geoipError = ref(false)
const failedAction = ref<HeaderAction | null>(null)
const moduleOpen = ref(false)
const moreOpen = ref(false)
const moreButton = ref<{ focus: () => void } | null>(null)
const helpOpen = ref(false)
const languageOpen = ref(false)
const upgradeOpen = ref(false)
/** 沒有新版、只有作業要接回時也要能開；開過就留著，關閉動畫才做得完 */
const upgradeShown = ref(false)
const { status: upgradeStatus, offline: upgradeOffline, jobId: upgradeJobId, upgradedTo, start: startUpgrade, dismiss: dismissUpgrade, refresh: refreshUpgrade } = useUpgradeJob({
  enabled: () => props.data.admin.type === 0,
  hasUpdate: () => props.data.update !== null,
  onFound: () => { upgradeShown.value = upgradeOpen.value = true },
})
// 頁面資料在升級後還是舊的，看著升完時由這裡換成新版號
const version = computed(() => upgradedTo.value ?? props.data.currentVersion)
const update = computed(() => props.data.update?.version === upgradedTo.value ? null : props.data.update)
// 沒有新版也沒有作業，視窗就沒有內容可顯示
watch(upgradeJobId, id => { if (id === null && !props.data.update) upgradeOpen.value = false })
const logoFailed = ref(false)
watch(() => props.data.brand.logoUrl, () => { logoFailed.value = false })
const flag = computed(() => flagOf(props.data.lang))
const { token } = theme.useToken()
const isRemote = computed(() => props.data.node.kind === 'remote')
// 名稱去掉前後空白；空字串時本機與遠端的替代文字不同
const nodeName = computed(() => props.data.node.label.trim() || t(isRemote.value ? 'shellStr.nodeUnnamed' : 'shellStr.nodeLocal'))
const nodeAria = computed(() => isRemote.value ? t('shellStr.nodeAriaRemote', nodeName.value) : t('shellStr.nodeAriaLocal'))
const nodeStyle = computed(() => ({ background: token.value.colorFillTertiary, color: token.value.colorText, borderRadius: `${token.value.borderRadius}px` }))
const nodeMuted = computed(() => ({ color: token.value.colorTextSecondary }))
const languageName = computed(() => `${t('commonStr.changeLang')}: ${t(`shellStr.lang${props.data.lang}`)}`)
// 切換的是全站語言，受限帳號不能改
const canChangeLanguage = computed(() => props.data.admin.type === 0)
const handlers: Record<HeaderAction, () => void> = {
  help: () => { helpOpen.value = true },
  language: () => { languageOpen.value = true },
  logout: () => confirmAction('baseStr.exit', async () => {
    localStorage.removeItem('autoKey')
    localStorage.removeItem('time')
    // 自己接住：confirmAction 的 notifyError 用的是頁面字典
    try {
      await logout()
    } catch (err) {
      void message.error((err instanceof ApiError && err.message) || t('commonStr.errorInfo'))
    }
  }, undefined, t),
}
function badgeText(badge: GeoipBadge): string {
  return badge.version || t(badge.exists ? 'geoipStr.statusOk' : 'geoipStr.notDownloaded')
}
async function reload(): Promise<void> {
  error.value = false
  try { nginx.value = await loadNginxInfo() } catch { error.value = true }
}
async function reloadGeoip(): Promise<void> {
  geoipError.value = false
  try { geoip.value = await loadGeoipBadges() } catch { geoipError.value = true }
}
function action(name: HeaderAction): void {
  failedAction.value = null
  try { runHeaderAction(name, handlers) } catch { failedAction.value = name }
}
function openUpgrade(): void {
  upgradeOpen.value = true
  refreshUpgrade()
}
/** antd 的選單列 Tab 走不到，補成可聚焦；ref 執行時外層 li 可能還沒接上，等這輪更新完再找 */
function rowRef(content: unknown): void {
  if (!(content instanceof HTMLElement)) return
  void nextTick(() => {
    const row = content.closest<HTMLElement>('[role="menuitem"]')
    if (row) row.tabIndex = 0
  })
}
/**
 * Enter 由 antd 觸發 click，這裡只補空白鍵。兩鍵都要擋預設動作：selectMore 會把焦點移到「更多」鈕，
 * 沒擋的話瀏覽器會接著按下它，選單又打開。antd 把 keydown 標成 MouseEventHandler，所以收較寬的 Event
 */
function pressRow(event: Event): void {
  if (!(event instanceof KeyboardEvent) || (event.key !== 'Enter' && event.key !== ' ')) return
  event.preventDefault()
  if (event.key === ' ' && event.currentTarget instanceof HTMLElement) event.currentTarget.click()
}
function selectMore(name: 'help' | 'logout' | 'nginx' | 'retry' | 'retryGeoip' | 'upgrade'): void {
  // 選單列隨選單隱藏，先把焦點交回「更多」鈕，對話框關閉後才回得來
  moreButton.value?.focus()
  moreOpen.value = false
  if (name === 'nginx') moduleOpen.value = true
  else if (name === 'retry') void reload()
  else if (name === 'retryGeoip') void reloadGeoip()
  else if (name === 'upgrade') openUpgrade()
  else action(name)
}
onMounted(() => { void reload(); void reloadGeoip() })
</script>

<template>
  <header class="shell-header">
    <Button type="text" :aria-label="t('shellStr.toggleLeft')" aria-controls="shell-nav" :aria-expanded="leftOpen" @click="emit('toggleLeft')"><MenuFoldOutlined aria-hidden="true" /></Button>
    <span class="shell-brand"><img v-if="data.brand.logoUrl && !logoFailed" :src="data.brand.logoUrl" :alt="t('shellStr.logo')" @error="logoFailed = true" /><span v-else>{{ data.projectName }} {{ version }}</span></span>
    <Tooltip :title="nodeAria" :trigger="['hover', 'focus']">
      <span class="shell-node" role="note" tabindex="0" :aria-label="nodeAria" :style="nodeStyle">
        <CloudServerOutlined v-if="isRemote" class="shell-node-icon" aria-hidden="true" :style="nodeMuted" />
        <DesktopOutlined v-else class="shell-node-icon" aria-hidden="true" :style="nodeMuted" />
        <span v-if="isRemote" class="shell-node-prefix" aria-hidden="true" :style="nodeMuted">{{ t('shellStr.nodeRemote') }}</span>
        <span class="shell-node-name" aria-hidden="true">{{ nodeName }}</span>
      </span>
    </Tooltip>
    <Button type="text" :aria-label="t('shellStr.toggleRight')" :aria-expanded="rightOpen" @click="emit('toggleRight')"><CommentOutlined aria-hidden="true" /></Button>
    <Button v-if="compact && canChangeLanguage" type="text" data-shell-language :aria-label="languageName" @click="action('language')"><img :src="`/img/${flag}.svg`" alt="" aria-hidden="true" /></Button>
    <Dropdown v-if="compact" v-model:open="moreOpen" :trigger="['click']" overlay-class-name="shell-more-dropdown">
      <Button ref="moreButton" type="text" :aria-label="t('shellStr.more')"><MoreOutlined aria-hidden="true" /></Button>
      <template #overlay>
        <Menu>
          <MenuItemGroup key="info">
            <template #title>
              <div>{{ t('commonStr.currentUser') }}: {{ data.admin.name }}</div>
              <div class="shell-geoip">{{ t('geoipStr.headerLabel') }}: <span v-for="badge in geoip" :key="badge.name" class="shell-geoip-badge">{{ badge.name }} {{ badgeText(badge) }}</span></div>
            </template>
          </MenuItemGroup>
          <!-- 動作列接在群組後面：antd 的群組也是 li，放進去會變成 li 包 li -->
          <MenuItem v-if="geoipError" key="geoError" @click="selectMore('retryGeoip')" @keydown="pressRow"><span :ref="rowRef" role="alert">{{ t('geoipStr.headerLabel') }}: {{ t('shellStr.loadError') }} {{ t('shellStr.retry') }}</span></MenuItem>
          <MenuItem v-if="nginx?.version" key="nginx" @click="selectMore('nginx')" @keydown="pressRow"><span :ref="rowRef">Nginx {{ nginx.version }} ({{ nginx.modules.length }} {{ t('nginxStr.moduleCount') }})</span></MenuItem>
          <MenuItem key="help" @click="selectMore('help')" @keydown="pressRow"><span :ref="rowRef">{{ t('commonStr.userTutorial') }}</span></MenuItem>
          <MenuItem key="logout" @click="selectMore('logout')" @keydown="pressRow"><span :ref="rowRef">{{ t('commonStr.exit') }}</span></MenuItem>
          <MenuItem v-if="update" key="update" @click="selectMore('upgrade')" @keydown="pressRow"><span :ref="rowRef" class="shell-update" data-shell-update>{{ t('shellStr.upgradeNotice', update.version) }}</span></MenuItem>
          <MenuItem v-if="error" key="error" @click="selectMore('retry')" @keydown="pressRow"><span :ref="rowRef" role="alert">{{ t('shellStr.loadError') }} {{ t('shellStr.retry') }}</span></MenuItem>
        </Menu>
      </template>
    </Dropdown>
    <div v-else class="shell-header-details">
      <Button v-if="nginx?.version" type="text" @click="moduleOpen = true">Nginx {{ nginx.version }} ({{ nginx.modules.length }} {{ t('nginxStr.moduleCount') }})</Button>
      <span v-if="error" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="reload">{{ t('shellStr.retry') }}</Button></span>
      <span class="shell-geoip" data-testid="shell-geoip">{{ t('geoipStr.headerLabel') }}: <span v-for="badge in geoip" :key="badge.name" class="shell-geoip-badge">{{ badge.name }} {{ badgeText(badge) }}</span><span v-if="geoipError" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="reloadGeoip">{{ t('shellStr.retry') }}</Button></span></span>
      <span>{{ t('commonStr.currentUser') }}: {{ data.admin.name }}</span>
      <Button type="text" @click="action('help')">{{ t('commonStr.userTutorial') }}</Button>
      <Button v-if="canChangeLanguage" type="text" data-shell-language :aria-label="languageName" @click="action('language')"><img :src="`/img/${flag}.svg`" alt="" aria-hidden="true" /> {{ t(`shellStr.lang${data.lang}`) }}</Button>
      <Button type="text" @click="action('logout')">{{ t('commonStr.exit') }}</Button>
      <Button v-if="update" size="small" class="shell-update" data-shell-update @click="openUpgrade">{{ t('shellStr.upgradeNotice', update.version) }}</Button>
    </div>
    <span v-if="failedAction" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="action(failedAction)">{{ t('shellStr.retry') }}</Button></span>
    <HelpDialog v-model:open="helpOpen" :lang="data.lang" />
    <LanguageDialog v-model:open="languageOpen" :current="data.lang" :t="t" />
    <NginxModulesModal v-model:open="moduleOpen" :modules="nginx?.modules || []" />
    <UpgradeDialog v-if="data.update || upgradeShown" v-model:open="upgradeOpen" :update="data.update" :status="upgradeStatus" :job-id="upgradeJobId" :offline="upgradeOffline" :lang="data.lang"
      :admin="data.admin" :current-version="version" :start="startUpgrade" @dismiss="dismissUpgrade" />
  </header>
</template>

<style scoped>
.shell-header { display: flex; align-items: center; gap: 0.5rem; min-width: 0; height: 60px; }
.shell-brand { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shell-brand img { max-width: min(160px, 100%); max-height: 40px; object-fit: contain; }
.shell-node { display: inline-flex; flex-shrink: 0; align-items: center; gap: 6px; box-sizing: border-box; height: 32px; max-width: 160px; padding: 0 10px; white-space: nowrap; }
.shell-node-icon { flex-shrink: 0; font-size: 16px; }
.shell-node-prefix { flex-shrink: 0; }
.shell-node-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
@media (min-width: 1280px) { .shell-node { max-width: 220px; } }
@media (max-width: 480px) {
  .shell-header { gap: 4px; }
  .shell-node { max-width: 108px; padding: 0 8px; }
  .shell-node-prefix { display: none; }
}
.shell-header img:not(.shell-brand img) { width: 16px; }
.shell-geoip { display: inline-flex; align-items: baseline; flex-wrap: wrap; column-gap: 12px; }
.shell-geoip-badge { white-space: nowrap; }
.shell-header-details { display: flex; align-items: center; flex-wrap: wrap; gap: 0.25rem; min-width: 0; }
:global(.shell-more-dropdown .ant-dropdown-menu) { border: 1px solid #E3DFD5; box-shadow: none; }
/* antd 按鈕的預設與 :not():hover 樣式較具體，選擇器要比它多幾個 class */
span.shell-update,
.shell-header .shell-update.ant-btn { display: inline-block; padding: 0 8px; border: 1px solid #E8CF9A; border-radius: 4px; background: #FAF3E3; color: #8A6516; box-shadow: none; }
.shell-header .shell-update.ant-btn:not(:disabled):hover,
span.shell-update:hover { border-color: #C6613F; color: #9C4A2C; }
</style>
