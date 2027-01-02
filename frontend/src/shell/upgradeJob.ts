import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ApiError, SessionExpiredError } from '../shared/http'
import { loadUpgradeStatus, startUpgrade } from './api'
import { t } from './i18n'
import type { ShellData, UpgradeNode, UpgradeStatus, UpgradeStep, UpgradeStepState } from './types'

export const UPGRADE_JOB_KEY = 'nwu-upgrade-job'
/** 上一次回來後隔多久再查 */
const POLL_DELAY_MS = 2000
/** 單次查詢的上限，超過當成連不到 */
const REQUEST_TIMEOUT_MS = 10000

// 瀏覽器可能整個擋掉 localStorage，讀寫都會丟例外；這時只是不能跨重新整理接回
function readJob(): string | null {
  try { return window.localStorage.getItem(UPGRADE_JOB_KEY) } catch { return null }
}
function writeJob(id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(UPGRADE_JOB_KEY)
    else window.localStorage.setItem(UPGRADE_JOB_KEY, id)
  } catch { /* 寫入失敗時略過 */ }
}

export interface UpgradeJobOptions {
  /** 只有超級管理員能查狀態 */
  enabled: () => boolean
  hasUpdate: () => boolean
  /** 載入外框後接回一個作業 */
  onFound: () => void
}

/**
 * 追蹤一次升版：jobId 是這次的作業（記住的、這一頁送出的，或看到正在執行的），null 代表沒有。
 * 有作業時連不到就設 offline 並繼續查，status 保留上一次的內容。
 */
export function useUpgradeJob({ enabled, hasUpdate, onFound }: UpgradeJobOptions) {
  const status = ref<UpgradeStatus | null>(null)
  const offline = ref(false)
  const jobId = ref<string | null>(null)
  /** 這一頁看著升完的版號；頁首的版號在重新整理前都還是舊的 */
  const upgradedTo = ref<string | null>(null)
  let request: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  /** 載入後還沒有成功讀過狀態，這時找到的作業要自動開視窗 */
  let loading = true
  /** 這一頁送出的作業還沒出現在狀態裡 */
  let awaiting = false
  let sawRunning = false

  function clearTimer(): void {
    clearTimeout(timer)
    timer = undefined
  }

  function forget(): void {
    jobId.value = null
    offline.value = awaiting = sawRunning = false
    writeJob(null)
  }

  const finished = (): boolean => jobId.value !== null && status.value?.jobId === jobId.value && status.value.state !== 'running' && status.value.state !== 'idle'

  /** 記下新狀態；回傳還要不要繼續查 */
  function accept(next: UpgradeStatus): boolean {
    // 是 JSON 但不是作業狀態（空的、缺欄位、升版中卻沒有作業編號）：當成連不到，不蓋掉上一次的狀態
    if (typeof next?.state !== 'string' || !Array.isArray(next.steps)) throw new ApiError('')
    const running = next.state === 'running'
    if (running && (typeof next.jobId !== 'string' || next.jobId === '')) throw new ApiError('')
    status.value = next
    offline.value = false
    if (running) {
      jobId.value = next.jobId
      awaiting = false
      sawRunning = true
      return true
    }
    if (jobId.value === null) return false
    if (next.jobId !== jobId.value) {
      if (awaiting) return true
      forget()
      return false
    }
    awaiting = false
    if (!finished()) return true
    if (next.state === 'success' && sawRunning) upgradedTo.value = next.to
    return false
  }

  async function read(): Promise<void> {
    clearTimer()
    const current = request = new AbortController()
    const timeout = setTimeout(() => current.abort(), REQUEST_TIMEOUT_MS)
    let again = false
    try {
      // 有作業、或已經成功讀過，405 與 404 就只是暫時連不上
      const next = await loadUpgradeStatus({ signal: current.signal, missingMeansNotInstalled: jobId.value === null && status.value === null })
      if (request !== current) return
      again = accept(next)
      if (loading && jobId.value !== null) onFound()
      loading = false
    } catch (err) {
      // 被新的查詢取代，或外框已卸載；登入失效時 http 層會帶回登入頁，登入後由記住的作業接回
      if (request !== current || err instanceof SessionExpiredError) return
      // 沒有作業就維持原狀；結果已經出來的也不因為再查失敗而收回
      again = jobId.value !== null && !finished()
      if (again) offline.value = true
    } finally {
      clearTimeout(timeout)
      if (request === current) request = null
    }
    if (again) timer = setTimeout(() => void read(), POLL_DELAY_MS)
  }

  /** 開視窗時在背景再查一次；已經在查或排著下一次就不用 */
  function refresh(): void {
    if (enabled() && !request && timer === undefined) void read()
  }

  /** 送出升版；被拒絕時 reject。成功後立刻查第一次，不等它回來 */
  async function start(version: string, password: string, code: string): Promise<void> {
    const id: unknown = await startUpgrade(version, password, code)
    // 沒有作業編號就接不回來，不能當成已經開始
    if (typeof id !== 'string' || id === '') throw new ApiError('')
    writeJob(id)
    if (disposed) return
    jobId.value = id
    awaiting = sawRunning = true
    loading = offline.value = false
    // 送出前發的查詢已經過時
    request?.abort()
    void read()
  }

  /** 看過結果，忘掉這次的作業 */
  function dismiss(): void {
    clearTimer()
    forget()
  }

  onMounted(() => {
    if (!enabled()) return
    jobId.value = readJob()
    if (hasUpdate() || jobId.value !== null) void read()
  })
  onBeforeUnmount(() => {
    disposed = true
    clearTimer()
    request?.abort()
    request = null
  })

  return { status, offline, jobId, upgradedTo, start, dismiss, refresh }
}

// 後端只給代碼，這裡對到字典的鍵；用 Map 查，不認識的代碼（含 constructor 之類）都落到「原因不明」
const REASON_KEYS = new Map<string, string>([
  ['alreadyCurrent', 'shellStr.upgradeReasonAlreadyCurrent'],
  ['space', 'shellStr.upgradeReasonSpace'],
  ['pull', 'shellStr.upgradeReasonPull'],
  ['compose', 'shellStr.upgradeReasonCompose'],
  ['backup', 'shellStr.upgradeReasonBackup'],
  ['start', 'shellStr.upgradeReasonStart'],
  ['health', 'shellStr.upgradeReasonHealth'],
  ['vip', 'shellStr.upgradeReasonVip'],
  ['rollback', 'shellStr.upgradeReasonRollback'],
  ['interrupted', 'shellStr.upgradeReasonInterrupted'],
  ['timeout', 'shellStr.upgradeReasonTimeout'],
  ['standbyPrepare', 'shellStr.upgradeReasonStandbyPrepare'],
  ['standbyLost', 'shellStr.upgradeReasonStandbyLost'],
])
const WARNING_KEYS = new Map<string, string>([
  ['upgraderOld', 'shellStr.upgradeWarnUpgraderOld'],
  ['upgraderOldPrimary', 'shellStr.upgradeWarnUpgraderOldPrimary'],
  ['confirmTimeout', 'shellStr.upgradeWarnConfirmTimeout'],
  ['confirmLost', 'shellStr.upgradeWarnConfirmLost'],
])
const STEP_KEYS = new Map<string, string>([
  ['backup', 'shellStr.upgradeStepBackup'],
  ['upgradeSelf', 'shellStr.upgradeStepUpgradeSelf'],
  ['verifySelf', 'shellStr.upgradeStepVerifySelf'],
  ['rollbackSelf', 'shellStr.upgradeStepRollbackSelf'],
  ['upgradeStandby', 'shellStr.upgradeStepUpgradeStandby'],
  ['verifyStandby', 'shellStr.upgradeStepVerifyStandby'],
  ['upgradePrimary', 'shellStr.upgradeStepUpgradePrimary'],
  ['verifyPrimary', 'shellStr.upgradeStepVerifyPrimary'],
  ['rollbackPrimary', 'shellStr.upgradeStepRollbackPrimary'],
  ['rollbackStandby', 'shellStr.upgradeStepRollbackStandby'],
])
const STEP_STATES: Record<UpgradeStepState, { key: string; tone: UpgradeRow['tone'] }> = {
  waiting: { key: 'shellStr.upgradeStateWaiting', tone: 'mut' },
  running: { key: 'shellStr.upgradeStateRunning', tone: 'now' },
  done: { key: 'shellStr.upgradeStateDone', tone: 'ok' },
  failed: { key: 'shellStr.upgradeStateFailed', tone: 'bad' },
  restored: { key: 'shellStr.upgradeStateRestored', tone: 'ok' },
}
const unknownReason = 'shellStr.upgradeReasonUnknown'
const reasonText = (code: string | null): string => t(REASON_KEYS.get(code ?? '') ?? unknownReason)
const isRollback = (step: UpgradeStep): boolean => step.key.startsWith('rollback')
/** 不照契約的步驟（null、沒有 key、不認識的狀態）不列出來；只比對自己的鍵，不會誤認 constructor 之類 */
const isReadable = (step: UpgradeStep | null): boolean => typeof step?.key === 'string' && Object.keys(STEP_STATES).includes(step.state)

export interface UpgradeRow {
  tone: 'ok' | 'bad' | 'mut' | 'now'
  state: string
  text: string
}
export interface UpgradeNotice {
  type: 'info' | 'warning' | 'error'
  text: string
}
export interface UpgradeView {
  kind: 'progress' | 'success' | 'rolledBack' | 'stopped' | 'compose' | 'failed'
  title: string
  intro?: string
  rows: UpgradeRow[]
  notices: UpgradeNotice[]
  /** 兩台的實際版本 */
  showNodes: boolean
  showLog: boolean
}

/** 主備兩台，依 role 找，不看陣列順序；單機是 null */
export function pairOf(status: UpgradeStatus | null): Record<UpgradeNode['role'], UpgradeNode> | null {
  const find = (role: UpgradeNode['role']) => status?.nodes?.find(node => node.role === role)
  const primary = find('primary')
  const standby = find('standby')
  return primary && standby ? { primary, standby } : null
}

function stepText(step: UpgradeStep, status: UpgradeStatus, from: string): string | null {
  const key = STEP_KEYS.get(step.key)
  if (!key) return null
  if (step.key === 'backup' && status.nodes) {
    const node = step.state === 'failed' && step.node ? status.nodes.find(item => item.ip === step.node) : undefined
    if (!node) return t('shellStr.upgradeStepBackupHa')
    return t(node.role === 'primary' ? 'shellStr.upgradeStepBackupPrimary' : 'shellStr.upgradeStepBackupStandby', node.ip)
  }
  if (isRollback(step)) return t(key, from)
  const pair = pairOf(status)
  return t(key, step.node ?? (step.key === 'upgradePrimary' ? pair?.primary.ip : pair?.standby.ip) ?? '')
}

function rowsOf(kind: UpgradeView['kind'], status: UpgradeStatus, lang: ShellData['lang'], from: string): UpgradeRow[] {
  const failures = status.steps.filter(step => step.state === 'failed')
  const row = (state: UpgradeStepState, text: string): UpgradeRow => ({ tone: STEP_STATES[state].tone, state: t(STEP_STATES[state].key), text })
  const unfinished = kind === 'progress' || kind === 'success'
  if (!unfinished && failures.length === 0) return [row('failed', reasonText(status.reason))]
  // 「主節點退回：退回失敗」是重複的話
  const messageOf = (step: UpgradeStep) => isRollback(step) && step.message === 'rollback' ? null : step.message
  // 沒有任何一步寫原因時，把整個作業的原因接在第一個失敗的步驟
  // 退回失敗說的是退回那一步，不是先失敗的升級步驟
  const blamed = (status.reason === 'rollback' ? failures.find(isRollback) : undefined) ?? failures[0]
  const fallback = failures.some(step => step.message) ? undefined : blamed
  const listed = status.steps.filter(step => unfinished || (kind === 'stopped' ? step.state === 'failed' : step.state !== 'waiting'))
  return listed.flatMap(step => {
    const text = stepText(step, status, from)
    if (text === null) return []
    const code = messageOf(step === fallback ? { ...step, message: status.reason } : step)
    return [row(step.state, code ? `${text}${lang === 'en_US' ? ': ' : '：'}${reasonText(code)}` : text)]
  })
}

/** reported 是後端給的全部步驟，包含沒有列出來的 */
function failedView(status: UpgradeStatus, reported: UpgradeStep[], lang: ShellData['lang']): Pick<UpgradeView, 'title' | 'notices'> {
  const failures = status.steps.filter(step => step.state === 'failed')
  // 退回失敗的那一台才需要人工處理；沒有退回失敗就看最後失敗的步驟
  const key = (failures.filter(isRollback).at(-1) ?? failures.at(-1))?.key ?? ''
  const primary = key.endsWith('Primary')
  const title = t(primary ? 'shellStr.upgradeFailedPrimary' : key.endsWith('Standby') ? 'shellStr.upgradeFailedStandby' : 'shellStr.upgradeFailedSelf')
  const standby = pairOf(status)?.standby
  const verified = status.steps.some(step => step.key === 'verifyStandby' && step.state === 'done')
  // 任何一處提到 VIP、備節點失聯或不認識的原因，就是位置不確定，不能說網站仍可連線
  const vipUnsure = [status.reason, ...reported.map(step => step?.message)]
    .some(code => code != null && (code === 'vip' || code === 'standbyLost' || !REASON_KEYS.has(code)))
  const parts: string[] = []
  if (primary && standby && verified && !vipUnsure) parts.push(t('shellStr.upgradeVipOnStandby', standby.ip))
  if (status.backupPath) parts.push(t('shellStr.upgradeBackupPath', status.backupPath))
  return { title, notices: parts.length ? [{ type: 'error', text: parts.join(lang === 'en_US' ? ' ' : '') }] : [] }
}

export interface UpgradeViewInput {
  status: UpgradeStatus | null
  jobId: string
  offline: boolean
  /** 狀態還沒有目標版號時用提示的版號 */
  version: string
  currentVersion: string
  lang: ShellData['lang']
}

/** 有作業時視窗要顯示什麼；連不到時一律是進度，不顯示任何結果 */
export function upgradeView({ status, jobId, offline, version, currentVersion, lang }: UpgradeViewInput): UpgradeView {
  const reported = status?.steps ?? []
  const job = status?.jobId === jobId ? { ...status, steps: reported.filter(isReadable) } : null
  const to = job?.to ?? version
  const from = job?.from ?? currentVersion
  const view: UpgradeView = { kind: 'progress', title: t('shellStr.upgradeRunning', to), rows: [], notices: [], showNodes: false, showLog: false }
  if (!job || offline || job.state === 'running' || job.state === 'idle') {
    view.rows = job ? rowsOf('progress', job, lang, from) : []
    view.notices = [offline ? { type: 'warning', text: t('shellStr.upgradeReconnect') } : { type: 'info', text: t('shellStr.upgradeKeepsGoing') }]
    return view
  }

  const pair = pairOf(job)
  const noChange: UpgradeNotice = { type: 'info', text: t('shellStr.upgradeNoChange') }
  if (job.state === 'stopped' && (job.reason ?? job.steps.find(step => step.state === 'failed')?.message) === 'compose') {
    return { ...view, kind: 'compose', title: t('shellStr.upgradeComposeTitle', to), intro: t(job.nodes ? 'shellStr.upgradeComposeHa' : 'shellStr.upgradeComposeSingle'), notices: [noChange] }
  }

  view.kind = job.state
  view.rows = rowsOf(job.state, job, lang, from)
  view.showLog = true
  if (job.state === 'success') {
    view.title = t('shellStr.upgradeDone', to)
    view.notices = job.warnings.map(code => ({ type: 'warning', text: t(WARNING_KEYS.get(code) ?? unknownReason) }))
    view.showLog = view.notices.length > 0
    if (!view.showLog && job.nodes) view.notices = [{ type: 'info', text: t('shellStr.upgradeDoneHa', to) }]
  } else if (job.state === 'rolledBack') {
    view.title = t('shellStr.upgradeRolledBack', from)
    const touched = reported.some(step => step?.key === 'upgradePrimary' && step.state !== 'waiting')
    if (job.nodes && !touched) view.notices = [{ type: 'info', text: t('shellStr.upgradePrimaryUntouched') }]
  } else if (job.state === 'stopped') {
    view.notices = [noChange]
    view.showNodes = pair !== null && pair.primary.version !== pair.standby.version
    if (!job.nodes) view.title = t('shellStr.upgradeStoppedSingle', from)
    // 兩台都查到而且相同，才能說兩台都維持
    else if (pair?.primary.version && !view.showNodes) view.title = t('shellStr.upgradeStoppedHa', pair.primary.version)
    else view.title = t('shellStr.upgradeStopped')
  } else {
    Object.assign(view, failedView(job, reported, lang))
  }
  return view
}
