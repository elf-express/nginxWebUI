<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Alert, Button, Modal, Tag } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { legacyDisableHa, type HaDisableResult } from './haApi'
import { legacyHaView } from './haView'
import { ASYC_DATA_LABEL, type AsycData } from './opsApi'
import type { HaStatus } from './types'

const props = defineProps<{ status: HaStatus | null; prev: HaStatus | null; afterSync: boolean; loadError: boolean }>()
const emit = defineEmits<{ changed: [] }>()

interface Notice { type: 'success' | 'info' | 'warning' | 'error'; text: string }
interface Field { name: string; label: string; value: string; ok?: boolean }
/** 確認視窗針對的配對 */
interface Target { standby: boolean; detached: boolean; vip: string; peerIp: string }

/** 停用已結束、還沒讀到新狀態；手上的讀數是停用前的 */
const outdated = ref(false)
const unconfirmed = computed(() => props.loadError || outdated.value)

const isUrgent = ({ type }: Notice) => type === 'error' || type === 'warning'

const view = computed(() => {
  if (!props.status) return
  const shown = legacyHaView(props.status, props.prev ?? undefined, props.afterSync)
  return shown.show ? shown : undefined
})
const isStandby = computed(() => view.value?.mode === 'standby')
const isDetached = computed(() => !!view.value?.warningKeys.includes('remoteStr.haDetached'))
const healthy = computed(() => !unconfirmed.value && view.value?.holderKey !== 'remoteStr.haUnknown' && !view.value?.warningKeys.length)

const fields = computed<Field[]>(() => {
  const { status } = props
  if (!status || !view.value) return []
  const reading = (text: string) => unconfirmed.value ? t('remoteStr.haUnknown') : text
  const yesNo = (value: boolean | null) => t(value ? 'remoteStr.haYes' : 'remoteStr.haNo')
  const vip = { name: 'vip', label: t('remoteStr.haVip'), value: status.vip ?? '' }
  if (isStandby.value) {
    return [
      { name: 'role', label: t('remoteStr.haRole'), value: t('remoteStr.haStandby') },
      vip,
      { name: 'here', label: t('remoteStr.haHere'), value: reading(status.hostFresh ? yesNo(status.vipHere) : t('remoteStr.haUnknown')) },
      { name: 'changed', label: t('remoteStr.haChanged'), value: reading(yesNo(status.localChanged)) },
    ]
  }
  const { holderKey = '', configKey = '' } = view.value
  const address = holderKey === 'remoteStr.haPrimary' ? status.selfIp : holderKey === 'remoteStr.haStandby' ? status.peerIp : ''
  return [
    vip,
    { name: 'holder', label: t('remoteStr.haHolder'), value: reading(address ? `${t(holderKey)} ${address}` : t(holderKey)) },
    { name: 'primary', label: t('remoteStr.haPrimary'), value: status.selfIp ?? '' },
    { name: 'standby', label: t(isDetached.value ? 'remoteStr.haFormer' : 'remoteStr.haStandby'), value: status.peerIp ?? '' },
    { name: 'config', label: t('remoteStr.haConfig'), value: reading(t(configKey)), ok: !unconfirmed.value && configKey === 'remoteStr.haMatch' },
  ]
})

function hintText(key: string) {
  if (key === 'remoteStr.haSync' || key === 'remoteStr.haPartialSync') return t(key, t('remoteStr.asycSelect'))
  if (key !== 'remoteStr.haApplyPending') return t(key)
  const names = props.status!.applyPending.map(code => code in ASYC_DATA_LABEL ? t(ASYC_DATA_LABEL[code as AsycData]) : code)
  return t(key, names.join(', '))
}
const notices = computed<Notice[]>(() => {
  if (props.loadError) return [{ type: 'error', text: t('remoteStr.haLoadError') }]
  if (!view.value || outdated.value) return []
  return [
    ...view.value.warningKeys.map((key): Notice => (
      { type: key === 'remoteStr.haLost' || key === 'remoteStr.haDual' ? 'error' : 'warning', text: t(key) })),
    ...view.value.hintKeys.map((key): Notice => ({ type: key === 'remoteStr.haRestored' ? 'success' : 'warning', text: hintText(key) })),
  ]
})

/** 停用結果；停用後狀態區會消失，結果要留著 */
const result = ref<Notice[]>([])
const target = shallowRef<Target>()
const open = ref(false)
const busy = ref(false)
const root = ref<HTMLElement | null>(null)
const stopButton = ref<InstanceType<typeof Button> | null>(null)
const resultBox = ref<HTMLElement | null>(null)
const progressBox = ref<HTMLElement | null>(null)
/** 換成另一組配對就遞增；請求回來時不同，代表結果不屬於現在這一組 */
let session = 0
/** 上一次讀到的配對；沒有啟用是空字串，還沒讀到是 undefined */
let pair: string | undefined

// ButtonProps 的型別沒有 id，寫在模板裡 vue-tsc 會擋
const cancelProps = computed(() => ({ id: 'ha-disable-cancel', disabled: busy.value }))
const confirmKeys = computed(() => {
  if (target.value?.standby) return { title: 'remoteStr.haLocalConfirm', impact: 'remoteStr.haLocalImpact' }
  if (target.value?.detached) return { title: 'remoteStr.haDetachedConfirm', impact: 'remoteStr.haDetachedImpact' }
  return { title: 'remoteStr.haConfirm', impact: 'remoteStr.haImpact' }
})

function aim(status: HaStatus) {
  target.value = { standby: isStandby.value, detached: isDetached.value, vip: status.vip ?? '', peerIp: status.peerIp ?? '' }
}

// ant 會在淡出後把焦點還給停用鈕，但停用成功後那顆鈕會消失，所以自己移
const focusAfterClose = () => nextTick(() => {
  const stop = stopButton.value?.$el as HTMLElement | undefined
  const box = result.value.length > 0 ? resultBox.value : stop?.isConnected ? stop : root.value
  box?.focus()
})

watch(() => props.status, status => {
  if (!status) return
  outdated.value = false
  // 備機的 peerId 是空字串，只能靠主機位址分辨；主機上改備機位址還是同一組
  const next = status.enabled ? [status.role, status.peerId, status.vip, status.role === 'backup' ? status.peerIp : ''].join() : ''
  if (next && pair !== undefined && next !== pair) {
    session++
    result.value = []
    busy.value = false
    if (open.value) void focusAfterClose()
    open.value = false
  }
  pair = next
  // 送出後文字固定成送出時的那一組；停用途中會先讀到備機已解除
  if (!open.value || busy.value) return
  if (next) return aim(status)
  open.value = false
  void focusAfterClose()
}, { immediate: true })

function openDialog() {
  if (busy.value || !props.status) return
  result.value = []
  aim(props.status)
  open.value = true
  void nextTick(() => document.getElementById('ha-disable-cancel')?.focus())
}

function outcome({ partial, reason, localOnly }: HaDisableResult, peerIp: string): Notice[] {
  if (localOnly) return [{ type: 'success', text: t('remoteStr.haLocalDone') }]
  if (!partial) return [{ type: 'success', text: t('remoteStr.haDisabled') }]
  const failed: Notice = { type: 'error', text: t('remoteStr.haPartial') }
  return reason === 'unreachable' ? [{ type: 'info', text: t('remoteStr.haPrimaryOnly', peerIp) }, failed] : [failed]
}

async function submit() {
  if (busy.value || !open.value || !target.value) return
  const { standby, peerIp } = target.value
  const current = session
  busy.value = true
  void nextTick(() => progressBox.value?.focus())
  let shown: Notice[] = []
  try {
    shown = outcome(await legacyDisableHa(), peerIp)
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (!(e instanceof SessionExpiredError)) {
      const text = (e instanceof ApiError && e.message) || t(standby ? 'remoteStr.haLocalError' : 'remoteStr.haDisableError')
      shown = [{ type: 'error', text }]
    }
  }
  if (current === session) {
    busy.value = false
    open.value = false
    result.value = shown
    outdated.value = true
    void focusAfterClose()
  }
  // 失敗也要重讀：逾時的時候後端可能已經停用
  emit('changed')
}

// 取消鈕、右上角 X、Esc 與點遮罩都走這裡
function cancel() {
  if (busy.value) return
  open.value = false
  void focusAfterClose()
}
</script>

<template>
  <div ref="root" tabindex="-1">
    <!-- role 容器都是常駐：報讀器只唸已存在的 live region 裡的變動 -->
    <div ref="resultBox" tabindex="-1" :class="{ 'ha-block': result.length }">
      <div class="ha-live" role="status">
        <Alert v-for="n in result.filter(n => !isUrgent(n))" :key="n.text" :type="n.type" show-icon role="presentation" :message="n.text" />
      </div>
      <div class="ha-live" role="alert">
        <Alert v-for="n in result.filter(isUrgent)" :key="n.text" :type="n.type" show-icon role="presentation" :message="n.text" />
      </div>
    </div>
    <section :class="{ 'ha-block': view || loadError, 'ha-panel': view }" :aria-labelledby="view ? 'ha-status-title' : undefined">
      <div v-if="view" class="ha-head">
        <h2 id="ha-status-title">{{ t('remoteStr.haStatus') }}</h2>
        <Tag v-if="!isStandby && !isDetached" :color="healthy ? 'success' : undefined">{{ t('remoteStr.haEnabled') }}</Tag>
        <Button v-if="status?.superAdmin" ref="stopButton" class="ha-stop" danger data-action="ha-disable" @click="openDialog">
          {{ t('remoteStr.haDisable') }}
        </Button>
      </div>
      <div class="ha-live" role="alert">
        <Alert v-for="n in notices.filter(isUrgent)" :key="n.text" :type="n.type" show-icon role="presentation" :message="n.text" />
      </div>
      <div class="ha-live" role="status">
        <Alert v-for="n in notices.filter(n => !isUrgent(n))" :key="n.text" :type="n.type" show-icon role="presentation" :message="n.text" />
      </div>
      <dl v-if="view" class="ha-list" aria-live="polite">
        <div v-for="f in fields" :key="f.name">
          <dt>{{ f.label }}</dt>
          <dd :data-field="f.name" :class="{ 'ha-ok': f.ok }">{{ f.value }}</dd>
        </div>
      </dl>
    </section>
    <Modal
      :open="open" :title="t(confirmKeys.title)" :width="520" :focus-trigger-after-close="false"
      :wrap-props="{ 'aria-describedby': 'ha-disable-impact' }"
      :ok-text="t('remoteStr.haDisable')" :ok-button-props="{ danger: true }" :confirm-loading="busy"
      :cancel-text="t('remoteStr.haCancel')" :cancel-button-props="cancelProps"
      @ok="submit" @cancel="cancel"
    >
      <div :aria-busy="busy"><p id="ha-disable-impact" class="ha-impact">{{ t(confirmKeys.impact, target?.vip ?? '') }}</p></div>
      <div ref="progressBox" class="ha-live" role="status" tabindex="-1">
        <Alert v-if="busy" type="info" show-icon role="presentation" :message="t('remoteStr.haDisabling')" />
      </div>
    </Modal>
  </div>
</template>

<style scoped>
.ha-block { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); margin-bottom: 16px; overflow-wrap: anywhere; }
.ha-panel { padding: 16px; border: 1px solid #E3DFD5; border-radius: 8px; }
.ha-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ha-head h2 { margin: 0; font-size: 16px; }
.ha-stop { margin-left: auto; }
.ha-live { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
/* 沒有內容時不佔 grid 間距；display: none 會讓它離開無障礙樹 */
.ha-live:empty { position: absolute; }
.ha-list { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); margin: 0; }
.ha-list dt { color: #52514E; }
.ha-list dd { margin: 0; overflow-wrap: anywhere; }
.ha-ok { color: #5D7044; }
.ha-impact { margin: 0 0 8px; overflow-wrap: anywhere; }
</style>
