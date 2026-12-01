<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { Drawer, Layout, LayoutSider, theme } from 'ant-design-vue'
import { t } from '../shared/i18n'
import { loadLocalType } from './api'
import { useShellState } from './state'
import ShellHeader from './ShellHeader.vue'
import ShellMenu from './ShellMenu.vue'
import AiPlaceholder from './AiPlaceholder.vue'
import type { ShellBootData } from './types'
import './shell.css'

defineProps<{ data: ShellBootData }>()
const { leftCollapsed, rightCollapsed, leftDrawerOpen, rightDrawerOpen, isMobile, isNarrow, layout, toggleLeft, toggleRight } = useShellState()
const localType = ref('')
const localTypeError = ref(false)
const { token } = theme.useToken()
let leftTrigger: HTMLElement | null = null
let rightTrigger: HTMLElement | null = null
const activePath = window.location.pathname
function openLeft(): void {
  if (isMobile.value && !leftDrawerOpen.value) leftTrigger = document.activeElement as HTMLElement | null
  toggleLeft()
}
function openRight(): void {
  if (isNarrow.value && !rightDrawerOpen.value) rightTrigger = document.activeElement as HTMLElement | null
  toggleRight()
}
function closeLeft(): void { leftDrawerOpen.value = false; void nextTick(() => leftTrigger?.focus()) }
function closeRight(): void { rightDrawerOpen.value = false; void nextTick(() => rightTrigger?.focus()) }
async function reloadLocalType(): Promise<void> {
  localTypeError.value = false
  try { localType.value = await loadLocalType() } catch { localTypeError.value = true }
}
onMounted(() => { void reloadLocalType() })
watchEffect(() => {
  document.body.style.setProperty('--admin-shell-top', `${layout.value.top}px`)
  document.body.style.setProperty('--admin-shell-left', `${layout.value.left}px`)
  document.body.style.setProperty('--admin-shell-right', `${layout.value.right}px`)
})
onBeforeUnmount(() => {
  for (const key of ['--admin-shell-top', '--admin-shell-left', '--admin-shell-right']) document.body.style.removeProperty(key)
})
</script>
<template>
  <Layout class="shell-layout">
    <ShellHeader :data="data" :compact="isNarrow" :style="{ background: token.colorBgContainer }" @toggle-left="openLeft" @toggle-right="openRight" />
    <LayoutSider v-if="!isMobile" class="shell-left" :width="200" :collapsed-width="64" :collapsed="leftCollapsed" :trigger="null">
      <ShellMenu :groups="data.groups" :active-path="activePath" :collapsed="leftCollapsed" :local-type="localType" />
      <span v-if="localTypeError" role="alert">{{ t('shellStr.loadError') }} <button type="button" @click="reloadLocalType">{{ t('shellStr.retry') }}</button></span>
    </LayoutSider>
    <Drawer v-else :open="leftDrawerOpen" placement="left" :width="'min(300px, 100vw)'" :title="t('commonStr.mainNav')" :get-container="false" :keyboard="true" @close="closeLeft">
      <ShellMenu :groups="data.groups" :active-path="activePath" :collapsed="false" :local-type="localType" />
      <span v-if="localTypeError" role="alert">{{ t('shellStr.loadError') }} <button type="button" @click="reloadLocalType">{{ t('shellStr.retry') }}</button></span>
    </Drawer>
    <LayoutSider v-if="!isNarrow && !rightCollapsed" class="shell-right" :width="300" :trigger="null"><AiPlaceholder /></LayoutSider>
    <Drawer v-if="isNarrow" :open="rightDrawerOpen" placement="right" :width="'min(300px, 100vw)'" :title="t('shellStr.toggleRight')" :get-container="false" :keyboard="true" @close="closeRight"><AiPlaceholder /></Drawer>
  </Layout>
</template>
