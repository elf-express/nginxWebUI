<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, watch, watchEffect } from 'vue'
import { Drawer, Layout, LayoutSider, theme } from 'ant-design-vue'
import { t } from './i18n'
import { useShellState } from './state'
import ShellHeader from './ShellHeader.vue'
import ShellMenu from './ShellMenu.vue'
import AiPanel from './AiPanel.vue'
import { installAiBridge, setReady } from './ai/bridge'
import { loadStatus, startFix, useAiFix } from './ai/store'
import type { ShellData } from './types'
import './shell.css'

defineProps<{ data: ShellData }>()
const { leftCollapsed, rightCollapsed, leftDrawerOpen, rightDrawerOpen, isMobile, isNarrow, layout, toggleLeft, toggleRight, showRight } = useShellState()
const { token } = theme.useToken()
let leftTrigger: HTMLElement | null = null
let rightTrigger: HTMLElement | null = null
let uninstallAi: (() => void) | null = null
const { state: ai } = useAiFix()
const activeDrawer = computed(() => leftDrawerOpen.value ? 'left' : rightDrawerOpen.value ? 'right' : null)
const pathname = window.location.pathname
function triggerFor(label: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>('#adminShellApp header button')).find(button => button.getAttribute('aria-label') === label) ?? null
}
function openLeft(): void {
  if (isMobile.value && leftDrawerOpen.value) { closeLeft(); return }
  if (isMobile.value && !leftDrawerOpen.value) leftTrigger = triggerFor(t('shellStr.toggleLeft'))
  toggleLeft()
}
function openRight(): void {
  if (isNarrow.value && rightDrawerOpen.value) { closeRight(); return }
  if (isNarrow.value && !rightDrawerOpen.value) rightTrigger = triggerFor(t('shellStr.toggleRight'))
  toggleRight()
}
function showAiPanel(): void {
  const active = document.activeElement
  if (isNarrow.value && !rightDrawerOpen.value && active instanceof HTMLElement && active !== document.body) rightTrigger = active
  showRight()
}
function closeLeft(): void { if (!leftDrawerOpen.value) return; leftDrawerOpen.value = false; void nextTick(() => leftTrigger?.focus()) }
function closeRight(): void { if (!rightDrawerOpen.value) return; rightDrawerOpen.value = false; void nextTick(() => rightTrigger?.focus()) }
watch(isMobile, mobile => { if (!mobile && leftDrawerOpen.value) closeLeft() }, { flush: 'sync' })
watch(isNarrow, narrow => { if (!narrow && rightDrawerOpen.value) closeRight() }, { flush: 'sync' })
function trapFocus(event: KeyboardEvent): void {
  if (event.key !== 'Tab' || !activeDrawer.value) return
  const drawer = document.querySelector<HTMLElement>(`#adminShellApp .ant-drawer-${activeDrawer.value}.ant-drawer-open`)
  if (!drawer) return
  const focusable = Array.from(drawer.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]')).filter(el => {
    if (el.tabIndex < 0 || el.matches(':disabled') || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    for (let current: HTMLElement | null = el; current && current !== drawer; current = current.parentElement) {
      const style = getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    return true
  })
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (!first || !last) { event.preventDefault(); drawer.focus(); return }
  if (event.shiftKey && (document.activeElement === drawer || document.activeElement === first || !drawer.contains(document.activeElement))) {
    event.preventDefault(); last.focus()
  } else if (!event.shiftKey && (document.activeElement === drawer || document.activeElement === last || !drawer.contains(document.activeElement))) {
    event.preventDefault(); first.focus()
  }
}
onMounted(() => {
  document.addEventListener('keydown', trapFocus, true)
  uninstallAi = installAiBridge((request) => { showAiPanel(); void startFix(request) })
  void loadStatus().then((configured) => { if (uninstallAi) setReady(configured) })
})
// 面板的重試直接呼叫 store；查詢由失敗變成功時，conf 頁讀的旗標要跟著更新
watch(() => ai.statusFailed, (failed) => {
  if (!failed && uninstallAi) setReady(ai.phase !== 'unknown' && ai.phase !== 'unconfigured')
})
watchEffect(() => {
  document.body.style.setProperty('--admin-shell-top', `${layout.value.top}px`)
  document.body.style.setProperty('--admin-shell-left', `${layout.value.left}px`)
  document.body.style.setProperty('--admin-shell-right', `${layout.value.right}px`)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', trapFocus, true)
  uninstallAi?.()
  uninstallAi = null
  for (const key of ['--admin-shell-top', '--admin-shell-left', '--admin-shell-right']) document.body.style.removeProperty(key)
})
</script>
<template>
  <Layout class="shell-layout">
    <ShellHeader :data="data" :compact="isNarrow" :left-open="isMobile ? leftDrawerOpen : !leftCollapsed" :right-open="isNarrow ? rightDrawerOpen : !rightCollapsed" :style="{ background: token.colorBgContainer }" @toggle-left="openLeft" @toggle-right="openRight" />
    <LayoutSider v-if="!isMobile && !leftCollapsed" class="shell-left" theme="light" :width="200" :trigger="null">
      <ShellMenu :groups="data.menu.groups" :node-label="data.node.label" :pathname="pathname" />
    </LayoutSider>
    <Drawer v-if="isMobile" :open="leftDrawerOpen" placement="left" :width="'min(300px, 100vw)'" :get-container="false" :keyboard="true" @close="closeLeft">
      <template #title><span id="shell-nav-title">{{ t('commonStr.mainNav') }}</span></template>
      <ShellMenu labelledby="shell-nav-title" :groups="data.menu.groups" :node-label="data.node.label" :pathname="pathname" />
    </Drawer>
    <LayoutSider v-if="!isNarrow && !rightCollapsed" class="shell-right" :style="{ background: token.colorBgContainer, color: token.colorText }" :width="300" :trigger="null"><AiPanel /></LayoutSider>
    <Drawer v-if="isNarrow" :open="rightDrawerOpen" placement="right" :width="'min(300px, 100vw)'" :title="t('shellStr.aiPanel')" :get-container="false" :keyboard="true" @close="closeRight"><AiPanel /></Drawer>
  </Layout>
</template>
