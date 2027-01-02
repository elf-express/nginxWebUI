<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { LoadingOutlined } from '@ant-design/icons-vue'
import { Alert, Button, Modal, Tag } from 'ant-design-vue'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { formatTime } from '../crowdsecGuard/view'
import { cancelRequest, disableHa, fetchHaStatus, type HaResult } from './haApi'
import { haView, type HaAction, type HaLine, type HaNotice } from './haView'
import type { HaPhase, HaStatus, HaSync } from './types'

/** request、confirm 是要開視窗；read 是每次成功讀到的狀態 */
const emit = defineEmits<{ read: [status: HaStatus | null]; request: []; confirm: [] }>()

const BUTTONS: Record<HaAction, { name: string; label: string; danger: boolean }> = {
  request: { name: 'ha-request', label: 'remoteStr.haSetPrimary', danger: false },
  cancelRequest: { name: 'ha-cancel-request', label: 'remoteStr.haCancelRequest', danger: true },
  confirm: { name: 'ha-confirm', label: 'remoteStr.haConfirmRequest', danger: false },
  disable: { name: 'ha-disable', label: 'remoteStr.haDisable', danger: true },
}
const FAST_PHASES: HaPhase[] = ['pending', 'incoming', 'confirmed', 'enabling']
/** 同步中沒有語氣：還沒成功也還沒失敗 */
const SYNC_TONE: Record<HaSync['state'], string> = {
  same: 'ok', pendingApply: 'ok', retrying: 'bad', paused: 'bad', unknown: 'warn', syncing: '',
}
const SERVICE_TONE: Record<string, string> = {
  'remoteStr.online': 'ok', 'remoteStr.running': 'ok', 'remoteStr.haUnreachableShort': 'bad', 'remoteStr.stopped': 'bad',
}

const status = shallowRef<HaStatus | null>(null)
const loadError = ref(false)
/** 動作已經有結果、還沒讀到新狀態；手上的狀態是動作之前的，不能再提供入口 */
const outdated = ref(false)
/** 不知道動作有沒有做到時的字串鍵；讀到新狀態之前也不顯示舊的畫面 */
const doubt = ref('')

/** 只採用最後發出的那一次；動作之前發出的讀取晚回來時是舊狀態 */
let request = 0
let reading = false
async function read() {
  const current = ++request
  reading = true
  try {
    const next = await fetchHaStatus()
    if (current !== request) return
    status.value = next ?? null
    loadError.value = false
    outdated.value = false
    // 讀到狀態就有答案了；要求還在等，代表沒有取消成功
    if (doubt.value !== 'remoteStr.haCancelError' || next?.phase !== 'pending') doubt.value = ''
    emit('read', status.value)
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (current === request && !(e instanceof SessionExpiredError)) loadError.value = true
  } finally {
    if (current === request) reading = false
  }
}
function reread() {
  outdated.value = true
  void read()
}
function retry() {
  loadError.value = false
  reread()
  void focusPanel()
}

const pace = computed(() => status.value && FAST_PHASES.includes(status.value.phase) ? 2000 : 5000)
let timer: ReturnType<typeof setInterval> | undefined
watch(pace, ms => {
  clearInterval(timer)
  timer = setInterval(() => {
    if (!reading) void read()
  }, ms)
}, { immediate: true })
onMounted(read)
onBeforeUnmount(() => {
  clearInterval(timer)
  request++
})

const view = computed(() => status.value && !(outdated.value && doubt.value) ? haView(status.value) : null)
const pair = computed(() => view.value?.pair ?? null)
/** 確認之後這一台的管理頁會關閉，讀不到是預期的 */
const failed = computed(() => loadError.value && status.value?.phase !== 'confirmed')
const action = computed(() => outdated.value || loadError.value ? null : view.value?.action ?? null)

const lineText = (line: HaLine) => 'text' in line ? line.text : t(line.key, ...line.args ?? [])
const isUrgent = ({ type }: HaNotice) => type === 'error' || type === 'warning'

/** 後端拒絕動作的原因；status 裡沒有，要留到下一個動作 */
const refusal = ref('')
const notices = computed(() => [
  ...[refusal.value, doubt.value && t(doubt.value)].filter(Boolean)
    .map((text): HaNotice => ({ type: 'error', lines: [{ text }] })),
  ...view.value?.notices ?? [],
])

const title = computed(() => {
  if (pair.value) return t('remoteStr.haStatus')
  return view.value?.title ? lineText(view.value.title) : t('menuStr.remote')
})
const progress = computed(() => {
  if (!view.value) return failed.value ? '' : t('remoteStr.haLoading')
  if (busy.value && !open.value) return t('remoteStr.haCancelling')
  return view.value.progress ? lineText(view.value.progress) : ''
})

const sync = computed(() => pair.value?.sync ?? { state: 'unknown' as const, key: 'remoteStr.haUndetermined', mailKey: null })
/** 已同步時只剩郵件在等，就只說郵件 */
const syncLines = computed(() => {
  const { state, key, mailKey } = sync.value
  return [...(state === 'same' && mailKey ? [] : [key]), ...(mailKey ? [mailKey] : [])]
})
const disconnected = computed(() => pair.value?.heartbeat?.connected === false)
/** 兩張卡中間的同步標示；不能確定時不說「自動同步」 */
const syncLabel = computed(() => {
  const { state, key } = sync.value
  if (disconnected.value || state === 'paused') return 'remoteStr.haSyncPaused'
  return state === 'syncing' || state === 'unknown' ? key : 'remoteStr.haAutoSync'
})
const linkDash = computed(() => disconnected.value ? '5 4' : undefined)

const root = ref<HTMLElement | null>(null)
const actionButton = ref<InstanceType<typeof Button> | null>(null)
const progressBox = ref<HTMLElement | null>(null)
const dialogProgressBox = ref<HTMLElement | null>(null)
/** 狀態按鈕還在就回到它，不在就到主備區，免得焦點掉到 body */
const focusPanel = () => nextTick(() => {
  const button = actionButton.value?.$el as HTMLElement | undefined
  if (button?.isConnected) button.focus()
  else root.value?.focus()
})

/** 送出要求與確認的視窗有了結果 */
function settled(kind: 'request' | 'confirm', result: HaResult) {
  // 送出要求被拒絕時原因在視窗裡、狀態沒有變；確認被拒絕而沒有指出欄位時，可能已經沒有權限或要求已經不在
  if (result.kind === 'refused' && (kind === 'request' || Object.keys(result.fields).length > 0)) return
  if (result.kind === 'refused') refusal.value = result.msg || t('remoteStr.haFailed')
  if (result.kind === 'unknown') doubt.value = 'remoteStr.haFailed'
  // 這一台可能馬上就連不到，不等讀取
  if (kind === 'confirm' && result.kind === 'ok' && status.value) status.value = { ...status.value, phase: 'confirmed', request: null }
  reread()
}
defineExpose({ read, settled, focus: focusPanel })

const busy = ref(false)
const open = ref(false)
/** 開窗時的 VIP；停用途中會先讀到已經解除，那時 status 已經沒有 VIP */
const targetVip = ref('')
/** 哪一組配對；備機的 peerId 是空字串，只能靠主機位址分辨，主機上改備機位址還是同一組 */
const pairKey = computed(() => {
  const now = status.value
  return now?.enabled ? [now.role, now.vip, now.role === 'backup' ? now.peerIp : now.peerId].join() : ''
})
/** 換成另一組配對就遞增；請求回來時不同，代表結果不屬於現在這一組 */
let session = 0
watch(pairKey, key => {
  if (key) {
    session++
    busy.value = false
    refusal.value = ''
  }
  // 送出後等結果；停用途中會先讀到已經解除
  if (!open.value || busy.value) return
  open.value = false
  void focusPanel()
})

function act() {
  refusal.value = ''
  doubt.value = ''
  switch (action.value) {
    case 'request': return emit('request')
    case 'confirm': return emit('confirm')
    case 'cancelRequest': return run(cancelRequest, 'remoteStr.haCancelError')
    case 'disable':
      targetVip.value = status.value?.vip ?? ''
      open.value = true
      void nextTick(() => document.getElementById('ha-disable-cancel')?.focus())
  }
}

/** failedKey 是不知道有沒有做到時的字串鍵 */
async function run(send: () => Promise<HaResult>, failedKey: string) {
  if (busy.value) return
  const current = session
  busy.value = true
  void nextTick(() => (open.value ? dialogProgressBox : progressBox).value?.focus())
  const result = await send()
  if (current === session) {
    busy.value = false
    open.value = false
    if (result.kind === 'refused') refusal.value = result.msg || t(failedKey)
    if (result.kind === 'unknown') doubt.value = failedKey
  }
  outdated.value = true
  // 不管結果都要重讀：逾時的時候後端可能已經做了
  await read()
  if (current === session) void focusPanel()
}

// ButtonProps 的型別沒有 id，寫在模板裡 vue-tsc 會擋
const cancelProps = computed(() => ({ id: 'ha-disable-cancel', disabled: busy.value }))
// 「保留主備」、右上角 X、Esc 與點遮罩都走這裡
function close() {
  if (busy.value) return
  open.value = false
  void focusPanel()
}
</script>

<template>
  <section ref="root" class="ha" tabindex="-1" aria-labelledby="ha-title">
    <!-- role 容器都是常駐：報讀器只唸已存在的 live region 裡的變動 -->
    <div role="alert">
      <Alert v-for="(n, i) in notices.filter(isUrgent)" :key="i" class="notice" :type="n.type" show-icon role="presentation">
        <template #message><div v-for="line in n.lines" :key="lineText(line)">{{ lineText(line) }}</div></template>
      </Alert>
    </div>
    <div role="status">
      <Alert v-for="(n, i) in notices.filter(n => !isUrgent(n))" :key="i" class="notice" :type="n.type" show-icon role="presentation">
        <template #message><div v-for="line in n.lines" :key="lineText(line)">{{ lineText(line) }}</div></template>
      </Alert>
    </div>
    <div class="box">
      <div :class="{ empty: !pair }">
        <h2 id="ha-title" :class="{ 'visually-hidden': pair }">{{ title }}</h2>
        <div role="alert">
          <Alert v-if="failed" class="failed" type="error" show-icon role="presentation" :message="t('remoteStr.haLoadError')" />
        </div>
        <Button v-if="failed" class="retry" size="small" data-action="retry" @click="retry">{{ t('commonStr.retry') }}</Button>
        <div aria-live="polite"><p v-if="view?.hint">{{ lineText(view.hint) }}</p></div>
        <div ref="progressBox" role="status" tabindex="-1">
          <p v-if="progress"><LoadingOutlined aria-hidden="true" /> {{ progress }}</p>
        </div>
        <p v-if="view?.note" class="note">{{ lineText(view.note) }}</p>
        <Button
          v-if="action && action !== 'disable' && !busy" ref="actionButton" :type="BUTTONS[action].danger ? 'default' : 'primary'"
          :danger="BUTTONS[action].danger" :data-action="BUTTONS[action].name" @click="act"
        >
          {{ t(BUTTONS[action].label) }}
        </Button>
      </div>
      <template v-if="pair">
        <div class="summary">
          <dl>
            <div><dt>{{ t('remoteStr.haVipLabel') }}</dt><dd data-field="vip">{{ pair.vip }}</dd></div>
            <div><dt>{{ t('remoteStr.haVipAt') }}</dt><dd data-field="vip-at">{{ t(pair.vipAt) }}</dd></div>
            <div>
              <dt>{{ t('remoteStr.haHeartbeat') }}</dt>
              <dd data-field="heartbeat" aria-live="polite" :class="pair.heartbeat && (disconnected ? 'bad' : 'ok')">
                {{ pair.heartbeat ? lineText(pair.heartbeat.row) : t('remoteStr.unknown') }}
              </dd>
            </div>
            <div>
              <dt>{{ t('remoteStr.haSyncState') }}</dt>
              <dd data-field="sync" aria-live="polite" :aria-busy="sync.state === 'syncing'" :class="SYNC_TONE[sync.state]">
                <div v-for="key in syncLines" :key="key">
                  <LoadingOutlined v-if="sync.state === 'syncing' && key === sync.key" aria-hidden="true" /> {{ t(key) }}
                </div>
              </dd>
            </div>
          </dl>
          <Button v-if="action === 'disable'" ref="actionButton" danger :data-action="BUTTONS.disable.name" @click="act">
            {{ t(BUTTONS.disable.label) }}
          </Button>
        </div>
        <div class="nodes">
          <template v-for="node in pair.nodes" :key="node.role">
            <div v-if="node.role === 'standby'" data-field="link" class="link" :class="{ off: disconnected, syncing: sync.state === 'syncing' }">
              <div v-if="pair.heartbeat" class="beat">{{ lineText(pair.heartbeat.center) }}</div>
              <svg viewBox="0 0 64 14" aria-hidden="true"><path d="M8 2L2 7l6 5M2 7h60M56 2l6 5-6 5" :stroke-dasharray="linkDash" /></svg>
              <div>{{ t(syncLabel) }}</div>
              <svg viewBox="0 0 64 14" aria-hidden="true"><path d="M2 7h58M54 2l6 5-6 5" :stroke-dasharray="linkDash" /></svg>
            </div>
            <div class="node" :class="{ hold: node.holdsVip, down: node.conn === 'remoteStr.haUnreachableShort' }" :data-node="node.role">
              <h3>
                {{ t(node.role === 'primary' ? 'remoteStr.haPrimary' : 'remoteStr.haStandby') }}
                <Tag v-if="node.local" color="blue">{{ t('remoteStr.haThisNode') }}</Tag>
                <Tag v-if="node.holdsVip" color="success">{{ t('remoteStr.haHoldsVip') }}</Tag>
              </h3>
              <div class="ip">{{ node.ip }}</div>
              <dl>
                <dt>{{ t('remoteStr.haConn') }}</dt><dd :class="SERVICE_TONE[node.conn]">{{ t(node.conn) }}</dd>
                <dt>{{ t('remoteStr.nginxCol') }}</dt><dd :class="SERVICE_TONE[node.nginx]">{{ t(node.nginx) }}</dd>
                <dt>{{ t('remoteStr.haKeepalived') }}</dt><dd :class="SERVICE_TONE[node.keepalived]">{{ t(node.keepalived) }}</dd>
              </dl>
              <time v-if="node.updatedAt" :datetime="node.updatedAt">{{ t('remoteStr.haLastUpdate', formatTime(Date.parse(node.updatedAt))) }}</time>
            </div>
          </template>
        </div>
      </template>
    </div>
    <Modal
      :open="open" :title="t('remoteStr.haConfirm')" :width="450" :focus-trigger-after-close="false"
      :wrap-props="{ 'aria-describedby': 'ha-disable-impact' }"
      :ok-text="t('remoteStr.haDisable')" :ok-button-props="{ danger: true }" :confirm-loading="busy"
      :cancel-text="t('remoteStr.haKeep')" :cancel-button-props="cancelProps"
      @ok="run(disableHa, 'remoteStr.haDisableError')" @cancel="close"
    >
      <div :aria-busy="busy"><p id="ha-disable-impact">{{ t('remoteStr.haImpact', targetVip) }}</p></div>
      <div ref="dialogProgressBox" role="status" tabindex="-1">
        <Alert v-if="busy" type="info" show-icon role="presentation" :message="t('remoteStr.haCancellingPair')" />
      </div>
    </Modal>
  </section>
</template>

<style scoped>
.ha { margin-bottom: 22px; }
.ha:focus { outline: none; }
.notice { margin-bottom: 12px; }
.box { border: 1px solid #E3DFD5; border-radius: 8px; background: #FFFFFF; }
.box p, .box dl, .box dd, h2, h3 { margin: 0; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.empty { padding: 26px 18px; text-align: center; }
.empty h2 { margin-bottom: 6px; font-size: 16px; font-weight: 600; color: #141413; }
.empty p { max-width: 560px; margin: 0 auto 14px; color: #52514E; }
.failed { margin-bottom: 12px; text-align: left; }
/* 已啟用時沒有 .empty 的內距 */
.box > :not(.empty) > .retry, .box > :not(.empty) .failed { margin: 12px 18px 0; }

.summary { display: flex; flex-wrap: wrap; gap: 8px 28px; align-items: center; padding: 14px 18px; border-bottom: 1px solid #EDEAE1; }
.summary dl { display: flex; flex: 1; flex-wrap: wrap; gap: 8px 28px; min-width: 0; }
.summary dt { font-size: 13px; color: #52514E; }
.summary dd { font-size: 16px; font-weight: 600; color: #141413; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

.nodes { display: grid; grid-template-columns: minmax(0, 1fr) 92px minmax(0, 1fr); gap: 8px; align-items: center; padding: 18px; }
.node { min-width: 0; padding: 14px 16px; border: 1px solid #E3DFD5; border-radius: 8px; background: #FFFFFF; }
.node.hold { padding: 13px 15px; border: 2px solid #C6613F; }
.node.down { border-color: #EBC3C0; background: #FBEDEC; }
.node h3 { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 16px; font-weight: 600; color: #141413; }
.node :deep(.ant-tag) { margin: 0; }
.ip { margin: 4px 0 8px; font-size: 20px; font-weight: 600; color: #141413; overflow-wrap: anywhere; }
.node dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; }
.node dt, .node dd { color: #52514E; overflow-wrap: anywhere; }
.node time { display: block; margin-top: 8px; font-size: 13px; color: #6E6C66; }

.summary dd.ok, .node dd.ok { color: #5D7044; }
.summary dd.bad, .node dd.bad { color: #A83A3A; }
.summary dd.warn { color: #8A6516; }

.link { font-size: 13px; text-align: center; color: #AD5233; }
.beat { margin-bottom: 14px; color: #5D7044; }
.link.off, .link.off .beat { color: #A83A3A; }
.link svg { display: block; width: 64px; height: 14px; margin: 2px auto; fill: none; stroke: currentColor; stroke-width: 2; }
.link.syncing svg { animation: ha-syncing 1.2s ease-in-out infinite; }
@keyframes ha-syncing { 50% { opacity: .35; } }

@media (max-width: 720px) {
  .nodes { grid-template-columns: minmax(0, 1fr); }
  /* 轉直後的高度是原本的寬度 64px，版面仍只算 14px；上下各補 25px 再留 4px，才不會蓋到文字 */
  .link svg { margin: 29px auto; transform: rotate(90deg); }
  .beat { margin-bottom: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .link.syncing svg { animation: none; }
}
</style>
