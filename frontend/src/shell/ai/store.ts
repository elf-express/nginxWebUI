import { reactive, readonly } from 'vue'
import { ApiError } from '../../shared/http'
import { t } from '../i18n'
import { applyFixToSource, loadAiStatus, requestFix } from './api'
import { emitApply } from './bridge'
import type { FixRequest, FixResult } from './types'

export type AiPhase = 'unknown' | 'unconfigured' | 'idle' | 'loading' | 'passed' | 'result' | 'error' | 'applied'
export type AiNotice = 'none' | 'overwrite' | 'editMode'

interface AiState {
  phase: AiPhase
  request: FixRequest | null
  result: FixResult | null
  error: string
  detail: string
  applying: boolean
  notice: AiNotice
  /** 狀態查詢失敗，面板提供重試 */
  statusFailed: boolean
}

function initial(): AiState {
  return { phase: 'unknown', request: null, result: null, error: '', detail: '', applying: false, notice: 'none', statusFailed: false }
}

// 面板在寬窄版面間會重新掛載，狀態放在模組層級
const state = reactive<AiState>(initial())
let seq = 0
let controller: AbortController | null = null

function message(error: unknown): string {
  return error instanceof ApiError && error.message ? error.message : t('aiStr.errRequest')
}

export async function loadStatus(): Promise<boolean> {
  try {
    const { configured } = await loadAiStatus()
    state.statusFailed = false
    if (state.phase === 'unknown' || state.phase === 'unconfigured') state.phase = configured ? 'idle' : 'unconfigured'
    return configured
  } catch {
    state.statusFailed = true
    if (state.phase === 'unknown') state.phase = 'unconfigured'
    return false
  }
}

/** 只處理最新一次：新的請求會中止前一次，晚到的舊結果丟棄；未設定 AI 時不送任何請求 */
export async function startFix(request: FixRequest): Promise<void> {
  if (state.phase === 'unconfigured') return
  controller?.abort()
  const current = new AbortController()
  controller = current
  const mine = ++seq
  Object.assign(state, { phase: 'loading', request, result: null, error: '', detail: '', applying: false, notice: 'none' })
  try {
    const response = await requestFix(request, current.signal)
    if (mine !== seq) return
    if (response.status === 'passed') {
      state.phase = 'passed'
    } else if (response.status === 'fix') {
      state.result = response
      state.phase = 'result'
    } else {
      state.error = response.message
      state.detail = response.detail
      state.phase = 'error'
    }
  } catch (error) {
    if (mine !== seq) return
    state.error = message(error)
    state.phase = 'error'
  } finally {
    if (controller === current) controller = null
  }
}

export function retry(): Promise<void> {
  return state.request ? startFix(state.request) : Promise.resolve()
}

/** 一般模式且來源唯一時先寫回資料庫，再通知 conf 頁改編輯器並重跑檢查 */
export async function apply(): Promise<void> {
  const result = state.result
  const request = state.request
  if (!result || !request || state.applying) return
  const mine = seq
  let writtenBack = false
  if (!request.editMode && result.source) {
    state.applying = true
    try {
      await applyFixToSource(result.source, result.original, result.replacement)
      writtenBack = true
    } catch (error) {
      // 期間若已有新請求或略過，不蓋掉較新的狀態
      if (mine === seq) Object.assign(state, { applying: false, error: message(error), detail: '', phase: 'error' })
      return
    }
    if (mine === seq) state.applying = false
  }
  const handled = emitApply({ main: result.main, file: result.file, line: result.line, original: result.original, replacement: result.replacement, writtenBack })
  if (mine !== seq) return
  if (!handled) {
    // 保留 request，面板顯示「重試」重新分析
    Object.assign(state, { error: t('aiStr.applyNotFound'), detail: '', phase: 'error' })
    return
  }
  state.notice = request.editMode ? 'editMode' : writtenBack ? 'none' : 'overwrite'
  state.phase = 'applied'
}

export function dismiss(): void {
  controller?.abort()
  controller = null
  seq++
  const keep = state.phase === 'unknown' || state.phase === 'unconfigured'
  Object.assign(state, { phase: keep ? state.phase : 'idle', result: null, error: '', detail: '', applying: false, notice: 'none' })
}

export function useAiFix() {
  return { state: readonly(state), loadStatus, startFix, retry, apply, dismiss }
}

export function resetAiFix(): void {
  controller?.abort()
  controller = null
  seq++
  Object.assign(state, initial())
}
