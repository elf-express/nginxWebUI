<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Alert, Button, ConfigProvider, Empty, Space, Spin, Switch, theme } from 'ant-design-vue'
import { antLocaleOf } from '../../shared/antLocale'
import { getLang, t } from '../../shared/i18n'
import LogTable from './LogTable.vue'
import type { LogTailData } from './types'
import { useLogTail } from './useLogTail'

const props = defineProps<{
  id: string
  /** Fills its container instead of the window, under a page that has its own h1. */
  embedded?: boolean
}>()
/** Sent for every response, also while the display is paused. */
const emit = defineEmits<{ state: [state: LogTailData['state']] }>()
const { latest, visibleLines, paused, following, loading, error, outdated, setPaused, setFollowing, retry } = useLogTail(props.id)
const { token } = theme.useToken()
const locale = antLocaleOf(getLang())
const viewportRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const manualRef = ref<HTMLTextAreaElement | null>(null)
/** Null until the reader uses the switch; until then the kind of log decides. */
const chosenWrap = ref<boolean | null>(null)
const manualText = ref<string | null>(null)
const copied = ref(false)
let contentObserver: ResizeObserver | undefined
const role = computed(() => latest.value?.role ?? 'access')
const wrap = computed({
  get: () => chosenWrap.value ?? role.value === 'error',
  set: (value) => { chosenWrap.value = value },
})
const pauseLabel = computed(() => t(paused.value ? 'logStr.resumeDisplay' : 'logStr.pauseDisplay'))
const stateLabel = computed(() => {
  // Polling has stopped, so "loading" would contradict the alert.
  if (outdated.value) return ''
  const keys = { ready: 'logStr.ready', missing: 'logStr.missing', unreadable: 'logStr.unreadable' } as const
  return latest.value ? t(keys[latest.value.state]) : t('logStr.loading')
})
const emptyLabel = computed(() => latest.value?.state === 'ready' ? t('logStr.emptyLog') : stateLabel.value)
const showEmpty = computed(() => !!latest.value && visibleLines.value.length === 0 && !error.value)
const pageStyle = computed(() => ({
  color: token.value.colorText, background: token.value.colorBgContainer,
  fontFamily: token.value.fontFamily, borderColor: token.value.colorBorder,
}))

function hasViewerSelection(): boolean {
  const selection = document.getSelection()
  const region = viewportRef.value
  return !!(selection && !selection.isCollapsed && region &&
    region.contains(selection.anchorNode) && region.contains(selection.focusNode))
}

function freezeSelection(): void {
  if (hasViewerSelection()) setFollowing(false)
}

function onScroll(): void {
  const region = viewportRef.value
  if (region && region.scrollHeight - region.scrollTop - region.clientHeight > 4) setFollowing(false)
}

function toggleFollowing(): void {
  const enabled = !following.value
  if (enabled && hasViewerSelection()) document.getSelection()?.removeAllRanges()
  setFollowing(enabled)
  if (enabled) void scrollToLatest()
}

async function scrollToLatest(): Promise<void> {
  await nextTick()
  const region = viewportRef.value
  if (region && following.value && !paused.value) region.scrollTop = region.scrollHeight
}

async function copyVisible(lines: readonly string[]): Promise<void> {
  const snapshot = lines.join('\n')
  copied.value = false
  manualText.value = null
  try {
    await navigator.clipboard.writeText(snapshot)
    copied.value = true
  } catch {
    manualText.value = snapshot
    await nextTick()
    manualRef.value?.focus()
    manualRef.value?.select()
  }
}

function reloadPage(): void {
  window.location.reload()
}

watch(latest, (data) => { if (data) emit('state', data.state) })
watch(visibleLines, () => { void scrollToLatest() })
onMounted(() => {
  document.addEventListener('selectionchange', freezeSelection)
  if (!contentRef.value || typeof ResizeObserver === 'undefined') return
  // The table turns into much taller cards only once it is measured, after the scroll above.
  contentObserver = new ResizeObserver(() => { void scrollToLatest() })
  contentObserver.observe(contentRef.value)
})
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', freezeSelection)
  contentObserver?.disconnect()
})
defineExpose({ copyVisible })
</script>

<template>
  <ConfigProvider :locale="locale">
    <component :is="embedded ? 'div' : 'main'" class="log-tail-page" :class="{ 'full-page': !embedded }" :style="pageStyle">
      <header class="viewer-header">
        <div v-if="$slots['path-extra'] || $slots.actions" class="viewer-heading">
          <div class="viewer-name">
            <component :is="embedded ? 'h2' : 'h1'" class="viewer-title">{{ t('logStr.viewerTitle') }}</component>
            <div class="viewer-path-row">
              <p class="log-path">{{ latest?.path }}</p>
              <slot name="path-extra" />
            </div>
          </div>
          <div class="viewer-actions"><slot name="actions" /></div>
        </div>
        <template v-else>
          <component :is="embedded ? 'h2' : 'h1'" class="viewer-title">{{ t('logStr.viewerTitle') }}</component>
          <p class="log-path">{{ latest?.path }}</p>
        </template>
        <div role="toolbar" :aria-label="t('logStr.toolbar')" class="toolbar">
          <Space class="toolbar-space" :size="[8, 8]">
            <Button :aria-label="pauseLabel" :aria-pressed="paused" @click="setPaused(!paused)">{{ pauseLabel }}</Button>
            <Button :aria-label="t('logStr.followLatest')" :aria-pressed="following" @click="toggleFollowing">{{ t('logStr.followLatest') }}</Button>
            <Button :aria-label="t('logStr.copyVisible')" :disabled="loading" @click="copyVisible(visibleLines)">{{ t('logStr.copyVisible') }}</Button>
            <label class="wrap-control">
              <Switch v-model:checked="wrap" :aria-label="t('logStr.wrapLines')" />
              <span>{{ t('logStr.wrapLines') }}</span>
            </label>
          </Space>
          <p data-testid="visible-range" class="viewer-range">{{ t('logStr.visibleRange', visibleLines.length, latest?.limit ?? 500) }}</p>
        </div>
        <p role="status" class="viewer-status">{{ copied ? t('logStr.copied') : stateLabel }}</p>
        <Alert v-if="error" type="error" show-icon role="alert" :message="error">
          <template #action>
            <Button v-if="outdated" @click="reloadPage">{{ t('spaStr.reload') }}</Button>
            <Button v-else :aria-label="t('logStr.retry')" :disabled="loading" @click="retry">{{ t('logStr.retry') }}</Button>
          </template>
        </Alert>
        <div v-if="manualText !== null" class="manual-copy">
          <Alert role="alert" type="warning" :message="t('logStr.clipboardDenied')" />
          <label for="log-manual-copy">{{ t('logStr.manualCopy') }}</label>
          <textarea id="log-manual-copy" ref="manualRef" readonly :value="manualText" :aria-label="t('logStr.manualCopy')" />
        </div>
      </header>
      <section ref="viewportRef" class="log-viewport" role="region" :aria-label="t('logStr.logContent')" :aria-busy="loading" tabindex="0" @scroll="onScroll">
        <div ref="contentRef">
          <Spin v-if="!latest && loading" :tip="t('logStr.loading')"><div class="loading-placeholder" /></Spin>
          <Empty v-if="showEmpty" :description="emptyLabel" />
          <LogTable v-if="visibleLines.length > 0" :lines="visibleLines" :role="role" :wrap="wrap" />
        </div>
      </section>
    </component>
  </ConfigProvider>
</template>

<style scoped>
.log-tail-page { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; }
.full-page { position: fixed; inset: 0; height: auto; }
.viewer-header { flex: none; padding: 16px; border-bottom: 1px solid; border-color: inherit; max-height: 65%; overflow-y: auto; }
.viewer-title { margin: 0 0 8px; font-size: 20px; line-height: 1.4; }
/* Embedded: smaller than the h1 of the page around it. */
h2.viewer-title { font-size: 15px; line-height: 22px; }
.log-path { margin: 0 0 12px; overflow-wrap: anywhere; }
/* The basis lets the actions wrap only when the name gets too narrow, not because the path is long. */
.viewer-heading { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 12px; margin-bottom: 12px; }
.viewer-name { flex: 1 1 240px; min-width: 0; }
.viewer-heading .viewer-title { margin-bottom: 4px; }
.viewer-path-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.viewer-path-row .log-path { margin: 0; min-width: 0; }
.viewer-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.toolbar { min-width: 0; }
.toolbar-space { display: flex; flex-wrap: wrap; }
.viewer-range { margin: 12px 0 0; overflow-wrap: anywhere; }
.wrap-control { display: inline-flex; align-items: center; gap: 8px; }
.viewer-status { margin: 12px 0 0; }
/* The gap above is a margin: rows would scroll through a padding, above the sticky table header.
   Scroll anchoring would hold a row in place when the rows change height, and that scroll would end following. */
.log-viewport { flex: 1; min-height: 0; min-width: 0; overflow: auto; overflow-anchor: none; margin-top: 16px; padding: 0 16px 16px; }
.log-viewport:focus-visible, textarea:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
.loading-placeholder { min-height: 80px; }
.manual-copy { margin-top: 12px; }
.manual-copy label { display: block; margin-top: 8px; }
textarea { box-sizing: border-box; width: 100%; height: 96px; white-space: pre; font-family: var(--font-mono, monospace); }
@media (max-width: 480px) {
  .viewer-header { padding: 12px; }
  .log-viewport { margin-top: 12px; padding: 0 12px 12px; }
}
</style>
