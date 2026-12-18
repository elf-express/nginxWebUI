<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Button, Dropdown, Menu, MenuItem } from 'ant-design-vue'
import { MenuFoldOutlined, CommentOutlined, MoreOutlined } from '@ant-design/icons-vue'
import { t } from './i18n'
import { loadGeoipBadges, loadNginxInfo } from './api'
import { runHeaderAction } from './actions'
import NginxModulesModal from './NginxModulesModal.vue'
import type { GeoipBadge, ShellData } from './types'

const props = defineProps<{ data: ShellData; compact: boolean; leftOpen: boolean }>()
const emit = defineEmits<{ toggleLeft: []; toggleRight: [] }>()
const nginx = ref<{ version: string; modules: string[] } | null>(null)
const error = ref(false)
const geoip = ref<GeoipBadge[]>([])
const geoipError = ref(false)
const failedAction = ref<'help' | 'language' | 'logout' | null>(null)
const moduleOpen = ref(false)
const moreOpen = ref(false)
const logoFailed = ref(false)
watch(() => props.data.brand.logoUrl, () => { logoFailed.value = false })
const flag = computed(() => ({ zh: 'cn', zh_TW: 'tw', en_US: 'gb' })[props.data.lang])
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
function action(name: 'help' | 'language' | 'logout'): void {
  failedAction.value = null
  try { runHeaderAction(name) } catch { failedAction.value = name }
}
function openRelease(url: string): void {
  moreOpen.value = false
  window.open(url, '_blank', 'noopener,noreferrer')
}
function selectMore(name: 'help' | 'logout' | 'nginx' | 'retry' | 'retryGeoip'): void {
  moreOpen.value = false
  if (name === 'nginx') moduleOpen.value = true
  else if (name === 'retry') void reload()
  else if (name === 'retryGeoip') void reloadGeoip()
  else action(name)
}
onMounted(() => { void reload(); void reloadGeoip() })
</script>

<template>
  <header class="shell-header">
    <Button type="text" :aria-label="t('shellStr.toggleLeft')" :aria-expanded="leftOpen" @click="emit('toggleLeft')"><MenuFoldOutlined aria-hidden="true" /></Button>
    <span class="shell-brand"><img v-if="data.brand.logoUrl && !logoFailed" :src="data.brand.logoUrl" :alt="t('shellStr.logo')" @error="logoFailed = true" /><span v-else>{{ data.projectName }} {{ data.currentVersion }}</span></span>
    <Button type="text" :aria-label="t('shellStr.toggleRight')" @click="emit('toggleRight')"><CommentOutlined aria-hidden="true" /></Button>
    <Button v-if="compact" type="text" data-shell-language :aria-label="`${t('commonStr.changeLang')}: ${t(`shellStr.lang${data.lang}`)}`" @click="action('language')"><img :src="`/img/${flag}.svg`" alt="" aria-hidden="true" /></Button>
    <Dropdown v-if="compact" v-model:open="moreOpen" :trigger="['click']" overlay-class-name="shell-more-dropdown">
      <Button type="text" :aria-label="t('shellStr.more')"><MoreOutlined aria-hidden="true" /></Button>
      <template #overlay>
        <Menu>
          <MenuItem key="account"><span>{{ t('commonStr.currentUser') }}: {{ data.admin.name }}</span></MenuItem>
          <MenuItem key="geo"><span class="shell-geoip">{{ t('geoipStr.headerLabel') }}: <span v-for="badge in geoip" :key="badge.name" class="shell-geoip-badge">{{ badge.name }} {{ badgeText(badge) }}</span></span></MenuItem>
          <MenuItem v-if="geoipError" key="geoError" @click="selectMore('retryGeoip')"><span role="alert">{{ t('geoipStr.headerLabel') }}: {{ t('shellStr.loadError') }} <button type="button" :aria-label="t('shellStr.retry')" @keydown.enter.stop>{{ t('shellStr.retry') }}</button></span></MenuItem>
          <MenuItem v-if="nginx?.version" key="nginx" @click="selectMore('nginx')"><button type="button" @keydown.enter.stop>Nginx {{ nginx.version }} ({{ nginx.modules.length }} {{ t('nginxStr.moduleCount') }})</button></MenuItem>
          <MenuItem key="help" @click="selectMore('help')"><button type="button" @keydown.enter.stop>{{ t('commonStr.userTutorial') }}</button></MenuItem>
          <MenuItem key="logout" @click="selectMore('logout')"><button type="button" @keydown.enter.stop>{{ t('commonStr.exit') }}</button></MenuItem>
          <MenuItem v-if="data.update" key="update" @click="openRelease(data.update.url)">
            <a data-shell-update-link :href="data.update.url" target="_blank" rel="noopener noreferrer" @keydown.enter.stop @click.prevent>
              {{ t('commonStr.newVersion') }} {{ data.update.version }} {{ t('commonStr.goDownload') }}
            </a>
          </MenuItem>
          <MenuItem v-if="error" key="error" @click="selectMore('retry')"><span role="alert">{{ t('shellStr.loadError') }} <button type="button" :aria-label="t('shellStr.retry')" @keydown.enter.stop>{{ t('shellStr.retry') }}</button></span></MenuItem>
        </Menu>
      </template>
    </Dropdown>
    <div v-else class="shell-header-details">
      <Button v-if="nginx?.version" type="text" :aria-label="t('nginxStr.moduleList')" @click="moduleOpen = true">Nginx {{ nginx.version }} ({{ nginx.modules.length }} {{ t('nginxStr.moduleCount') }})</Button>
      <span v-if="error" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="reload">{{ t('shellStr.retry') }}</Button></span>
      <span class="shell-geoip" data-testid="shell-geoip">{{ t('geoipStr.headerLabel') }}: <span v-for="badge in geoip" :key="badge.name" class="shell-geoip-badge">{{ badge.name }} {{ badgeText(badge) }}</span><span v-if="geoipError" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="reloadGeoip">{{ t('shellStr.retry') }}</Button></span></span>
      <span>{{ t('commonStr.currentUser') }}: {{ data.admin.name }}</span>
      <Button type="text" @click="action('help')">{{ t('commonStr.userTutorial') }}</Button>
      <Button type="text" :aria-label="t('commonStr.changeLang')" @click="action('language')"><img :src="`/img/${flag}.svg`" alt="" aria-hidden="true" /> {{ t(`shellStr.lang${data.lang}`) }}</Button>
      <Button type="text" @click="action('logout')">{{ t('commonStr.exit') }}</Button>
      <a v-if="data.update" data-shell-update-link :href="data.update.url" target="_blank" rel="noopener noreferrer">
        {{ t('commonStr.newVersion') }} {{ data.update.version }} {{ t('commonStr.goDownload') }}
      </a>
    </div>
    <span v-if="failedAction" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="action(failedAction)">{{ t('shellStr.retry') }}</Button></span>
    <NginxModulesModal v-model:open="moduleOpen" :modules="nginx?.modules || []" />
  </header>
</template>

<style scoped>
.shell-header { display: flex; align-items: center; gap: 0.5rem; min-width: 0; height: 60px; }
.shell-brand { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shell-brand img { max-width: 160px; max-height: 40px; object-fit: contain; }
.shell-header img:not(.shell-brand img) { width: 16px; }
.shell-geoip { display: inline-flex; align-items: baseline; flex-wrap: wrap; column-gap: 12px; }
.shell-geoip-badge { white-space: nowrap; }
.shell-header-details { display: flex; align-items: center; flex-wrap: wrap; gap: 0.25rem; min-width: 0; }
:global(.shell-more-dropdown .ant-dropdown-menu) { border: 1px solid rgba(0, 0, 0, 0.12); box-shadow: none; }
</style>
