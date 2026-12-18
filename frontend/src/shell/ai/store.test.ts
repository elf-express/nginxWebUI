import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setShellMessages } from '../i18n'
import { applyFixToSource, loadAiStatus, requestFix } from './api'
import { APPLY_EVENT } from './bridge'
import { apply, dismiss, loadStatus, resetAiFix, retry, startFix, useAiFix } from './store'
import type { AiCandidate, FixResponse } from './types'

vi.mock('./api', () => ({ loadAiStatus: vi.fn(), requestFix: vi.fn(), applyFixToSource: vi.fn() }))

const source: AiCandidate = { type: 'http', id: '7', line: 'ai_e2e_broken on', scope: 'http', page: '/adminPage/http', writable: true }
const fix: FixResponse = { status: 'fix', explanation: 'unknown directive', main: true, file: 'nginx.conf', line: 3, original: 'ai_e2e_broken on;', replacement: 'ai_e2e_fixed on;', source, candidates: [source] }
const request = { json: '{"nginxContent":""}', editMode: false }
const { state } = useAiFix()

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const listeners: ((e: Event) => void)[] = []

function captureApply(): unknown[] {
  const seen: unknown[] = []
  const listener = (e: Event) => seen.push((e as CustomEvent).detail)
  listeners.push(listener)
  window.addEventListener(APPLY_EVENT, listener)
  return seen
}

afterEach(() => {
  while (listeners.length) window.removeEventListener(APPLY_EVENT, listeners.pop()!)
})

beforeEach(() => {
  vi.clearAllMocks()
  resetAiFix()
  setShellMessages({ 'aiStr.errRequest': 'Could not get a fix from AI.' })
})

describe('ai fix store', () => {
  it('reads the configured state from the status endpoint', async () => {
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: true })
    expect(await loadStatus()).toBe(true)
    expect(state.phase).toBe('idle')
    resetAiFix()
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: false })
    expect(await loadStatus()).toBe(false)
    expect(state.phase).toBe('unconfigured')
    resetAiFix()
    vi.mocked(loadAiStatus).mockRejectedValueOnce(new ApiError('', 404))
    expect(await loadStatus()).toBe(false)
    expect(state.phase).toBe('unconfigured')
  })

  it('shows a fix, a passed check or the server error', async () => {
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    await startFix(request)
    expect(state.phase).toBe('result')
    expect(state.result?.original).toBe('ai_e2e_broken on;')
    vi.mocked(requestFix).mockResolvedValueOnce({ status: 'passed' })
    await startFix(request)
    expect(state.phase).toBe('passed')
    vi.mocked(requestFix).mockResolvedValueOnce({ status: 'error', code: 'BAD_REPLY', message: 'The AI reply cannot be applied.', detail: 'model said hi' })
    await startFix(request)
    expect(state.phase).toBe('error')
    expect(state.error).toBe('The AI reply cannot be applied.')
    expect(state.detail).toBe('model said hi')
    vi.mocked(requestFix).mockRejectedValueOnce(new ApiError(''))
    await startFix(request)
    expect(state.error).toBe('Could not get a fix from AI.')
  })

  it('keeps only the latest request when a new one starts during analysis', async () => {
    const first = deferred<FixResponse>()
    const second = deferred<FixResponse>()
    vi.mocked(requestFix).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const a = startFix(request)
    const b = startFix({ ...request, json: '{"n":2}' })
    second.resolve({ status: 'passed' })
    await b
    first.resolve(fix)
    await a
    expect(state.phase).toBe('passed')
    expect(vi.mocked(requestFix).mock.calls[0][1]?.aborted).toBe(true)
  })

  it('writes back a unique source before telling the conf page', async () => {
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    vi.mocked(applyFixToSource).mockResolvedValueOnce(undefined)
    await startFix(request)
    const seen = captureApply()
    await apply()
    expect(applyFixToSource).toHaveBeenCalledWith(source, 'ai_e2e_broken on;', 'ai_e2e_fixed on;')
    expect(seen).toEqual([{ main: true, file: 'nginx.conf', line: 3, original: 'ai_e2e_broken on;', replacement: 'ai_e2e_fixed on;', writtenBack: true }])
    expect(state.phase).toBe('applied')
    expect(state.notice).toBe('none')
  })

  it('only edits the editor without a unique source or in edit mode', async () => {
    vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, source: null })
    await startFix(request)
    let seen = captureApply()
    await apply()
    expect((seen[0] as { writtenBack: boolean }).writtenBack).toBe(false)
    expect(state.notice).toBe('overwrite')
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    await startFix({ ...request, editMode: true })
    seen = captureApply()
    await apply()
    expect((seen[0] as { writtenBack: boolean }).writtenBack).toBe(false)
    expect(state.notice).toBe('editMode')
    expect(applyFixToSource).not.toHaveBeenCalled()
  })

  it('reports a rejected write-back and retries the last request', async () => {
    vi.mocked(requestFix).mockResolvedValue(fix)
    vi.mocked(applyFixToSource).mockRejectedValueOnce(new ApiError('The setting was changed after the check. Run the check again.'))
    await startFix(request)
    await apply()
    expect(state.phase).toBe('error')
    expect(state.error).toContain('changed after the check')
    await retry()
    expect(requestFix).toHaveBeenCalledTimes(2)
    expect(state.phase).toBe('result')
  })

  it('shows an error with retry when the conf page cannot find the text to change', async () => {
    setShellMessages({ 'aiStr.applyNotFound': 'Could not find the text to change; please analyze again.' })
    vi.mocked(requestFix).mockResolvedValue({ ...fix, source: null })
    await startFix(request)
    const notFound = (e: Event) => { (e as CustomEvent<{ handled?: boolean }>).detail.handled = false }
    listeners.push(notFound)
    window.addEventListener(APPLY_EVENT, notFound)
    await apply()
    expect(state.phase).toBe('error')
    expect(state.error).toBe('Could not find the text to change; please analyze again.')
    expect(state.detail).toBe('')
    expect(state.request).toEqual(request)
    await retry()
    expect(requestFix).toHaveBeenCalledTimes(2)
    expect(state.phase).toBe('result')
  })

  it('dismiss returns to idle and drops a pending answer', async () => {
    const pending = deferred<FixResponse>()
    vi.mocked(requestFix).mockReturnValueOnce(pending.promise)
    const run = startFix(request)
    dismiss()
    pending.resolve(fix)
    await run
    expect(state.phase).toBe('idle')
    expect(state.result).toBeNull()
  })

  it('does not send a fix request when AI is not configured', async () => {
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: false })
    await loadStatus()
    await startFix(request)
    expect(requestFix).not.toHaveBeenCalled()
    expect(state.phase).toBe('unconfigured')
  })

  it('does not overwrite a newer request when a write-back finishes late', async () => {
    const write = deferred<void>()
    const next = deferred<FixResponse>()
    vi.mocked(requestFix).mockResolvedValueOnce(fix).mockReturnValueOnce(next.promise)
    vi.mocked(applyFixToSource).mockReturnValueOnce(write.promise)
    await startFix(request)
    const seen = captureApply()
    const applying = apply()
    const newer = startFix(request)
    write.resolve()
    await applying
    expect(state.phase).toBe('loading')
    expect(seen).toHaveLength(1)
    next.resolve({ status: 'passed' })
    await newer
    expect(state.phase).toBe('passed')
  })

  it('ignores a failed write-back after dismiss', async () => {
    const write = deferred<void>()
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    vi.mocked(applyFixToSource).mockReturnValueOnce(write.promise)
    await startFix(request)
    const seen = captureApply()
    const applying = apply()
    dismiss()
    write.reject(new ApiError('boom'))
    await applying
    expect(state.phase).toBe('idle')
    expect(seen).toHaveLength(0)
  })

  it('sends one write-back for a double apply', async () => {
    const write = deferred<void>()
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    vi.mocked(applyFixToSource).mockReturnValueOnce(write.promise)
    await startFix(request)
    const first = apply()
    const second = apply()
    write.resolve()
    await Promise.all([first, second])
    expect(applyFixToSource).toHaveBeenCalledTimes(1)
  })

  it('ignores an AbortError from a superseded request', async () => {
    const aborted = deferred<FixResponse>()
    vi.mocked(requestFix).mockImplementationOnce(() => new Promise<FixResponse>((_, reject) => {
      setTimeout(() => reject(new DOMException('aborted', 'AbortError')), 0)
    })).mockReturnValueOnce(aborted.promise)
    const a = startFix(request)
    const b = startFix(request)
    aborted.resolve({ status: 'passed' })
    await Promise.all([a, b])
    expect(state.phase).toBe('passed')
    expect(state.error).toBe('')
  })
})
