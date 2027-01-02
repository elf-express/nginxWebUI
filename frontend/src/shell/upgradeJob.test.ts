import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { ApiError, setRedirect } from '../shared/http'
import type { UpgradeStatus } from './types'
import { UPGRADE_JOB_KEY, useUpgradeJob } from './upgradeJob'

const idle: UpgradeStatus = {
  jobId: null, state: 'idle', from: null, to: null, steps: [], reason: null, warnings: [], backupPath: null, nodes: null,
  syncPaused: false, installed: true, codeRequired: false,
}
const running: UpgradeStatus = { ...idle, jobId: 'job-1', state: 'running', from: '1.0', to: '2.0' }
const success: UpgradeStatus = { ...running, state: 'success' }
const other: UpgradeStatus = { ...success, jobId: 'job-0' }

type Reply = { ok: boolean; status: number; redirected: boolean; url: string; json: () => Promise<unknown> }
const reply = (body: unknown, status = 200): Reply => ({ ok: status < 400, status, redirected: false, url: '', json: async () => body })
const ok = (status: UpgradeStatus) => reply({ success: true, obj: status })
const html = (): Reply => ({ ...reply(null), json: async () => { throw new SyntaxError('Unexpected token <') } })
const login = (): Reply => ({ ...reply(null), redirected: true, url: 'http://localhost/adminPage/login' })
/** 只有逾時或卸載才會結束的請求 */
const hang = (_url: string, init: RequestInit) => new Promise<Reply>((_, reject) => {
  init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})
function deferred() {
  let resolve!: (value: Reply) => void
  const promise = new Promise<Reply>(done => { resolve = done })
  return { promise, resolve }
}

const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Reply>>()
const found = vi.fn()
const redirect = vi.fn()
const statusCalls = () => fetcher.mock.calls.filter(([url]) => url === '/adminPage/update/status')
const signalOf = (call: number) => statusCalls()[call]![1].signal!

let wrapper: VueWrapper | undefined
let job: ReturnType<typeof useUpgradeJob>
/** 掛在空元件裡，掛載與卸載的行為才和外框一樣 */
async function load({ superAdmin = true, update = true } = {}) {
  wrapper = mount(defineComponent({
    setup() {
      job = useUpgradeJob({ enabled: () => superAdmin, hasUpdate: () => update, onFound: found })
      return () => null
    },
  }))
  await flushPromises()
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  fetcher.mockReset().mockResolvedValue(ok(idle))
  vi.stubGlobal('fetch', fetcher)
  setRedirect(redirect)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
  setRedirect(url => { window.location.href = url })
})

describe('useUpgradeJob', () => {
  it('polls one at a time', async () => {
    fetcher.mockResolvedValue(ok(running))
    await load()
    expect(statusCalls()).toHaveLength(1)
    const slow = deferred()
    fetcher.mockReturnValueOnce(slow.promise)
    await wait(1999)
    expect(statusCalls()).toHaveLength(1)
    await wait(1)
    expect(statusCalls()).toHaveLength(2)
    // 還沒回來：不再發，開窗也不另外查
    job.refresh()
    await wait(6000)
    expect(statusCalls()).toHaveLength(2)
    slow.resolve(ok(running))
    await flushPromises()
    // 從回來那一刻起算 2 秒；等待期間開窗也不插隊
    job.refresh()
    await wait(1999)
    expect(statusCalls()).toHaveLength(2)
    await wait(1)
    expect(statusCalls()).toHaveLength(3)
  })

  it('gives up a request after 10 seconds and keeps asking', async () => {
    fetcher.mockResolvedValueOnce(ok(running)).mockImplementationOnce(hang)
    await load()
    await wait(2000)
    await wait(9999)
    expect(signalOf(1).aborted).toBe(false)
    expect(job.offline.value).toBe(false)
    await wait(1)
    expect(signalOf(1).aborted).toBe(true)
    expect(job.offline.value).toBe(true)
    expect(job.status.value).toEqual(running)
    fetcher.mockResolvedValue(ok({ ...running, to: '2.1' }))
    await wait(2000)
    expect(statusCalls()).toHaveLength(3)
    expect(job.offline.value).toBe(false)
    expect(job.status.value!.to).toBe('2.1')
  })

  it.each([
    ['still running, same job', 'job-1', running], ['finished, same job', 'job-1', success],
    ['finished with a failure, same job', 'job-1', { ...running, state: 'failed' }], ['running, nothing remembered', null, running],
    ['another running job', 'job-9', running],
  ] as const)('reopens the remembered job: %s', async (_, remembered, status) => {
    if (remembered) localStorage.setItem(UPGRADE_JOB_KEY, remembered)
    fetcher.mockResolvedValue(ok(status))
    await load({ update: remembered === null })
    expect(found).toHaveBeenCalledTimes(1)
    expect(job.jobId.value).toBe('job-1')
    expect(job.status.value).toEqual(status)
    // 別人開始的作業只留在記憶體
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe(remembered)
    await wait(2000)
    expect(statusCalls()).toHaveLength(status.state === 'running' ? 2 : 1)
    expect(found).toHaveBeenCalledTimes(1)
  })

  it('reopens the remembered job once the server answers again', async () => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await load({ update: false })
    expect(found).not.toHaveBeenCalled()
    expect([job.offline.value, job.jobId.value]).toEqual([true, 'job-1'])
    fetcher.mockResolvedValue(ok(success))
    await wait(2000)
    expect(found).toHaveBeenCalledTimes(1)
    expect([job.offline.value, job.status.value]).toEqual([false, success])
  })

  it('forgets a remembered job the server no longer knows', async () => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockResolvedValue(ok(other))
    await load()
    expect(found).not.toHaveBeenCalled()
    expect(job.jobId.value).toBeNull()
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBeNull()
    expect(job.status.value).toEqual(other)
    await wait(10000)
    expect(statusCalls()).toHaveLength(1)
  })

  it.each([[false, null, 0], [true, null, 1], [false, 'job-1', 1], [true, 'job-1', 1]] as const)('asks the server only when there is an update or a remembered job: update %s, remembered %s', async (update, remembered, calls) => {
    if (remembered) localStorage.setItem(UPGRADE_JOB_KEY, remembered)
    await load({ update })
    await wait(10000)
    expect(statusCalls()).toHaveLength(calls)
  })

  it('never asks for a limited account', async () => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockResolvedValue(ok(running))
    await load({ superAdmin: false })
    job.refresh()
    await wait(10000)
    expect(fetcher).not.toHaveBeenCalled()
    expect(found).not.toHaveBeenCalled()
    expect([job.jobId.value, job.status.value]).toEqual([null, null])
    // 同一台電腦的超級管理員還要用它接回
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe('job-1')
  })

  it.each([405, 404])('405 with a remembered job keeps waiting (%i)', async code => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockResolvedValue(reply({}, code))
    await load()
    expect([job.offline.value, job.status.value, job.jobId.value]).toEqual([true, null, 'job-1'])
    await wait(2000)
    expect(statusCalls()).toHaveLength(2)
    fetcher.mockResolvedValue(ok(running))
    await wait(2000)
    expect([job.offline.value, job.status.value]).toEqual([false, running])
  })

  it.each([405, 404])('%i without any job means the upgrade service is not installed', async code => {
    fetcher.mockResolvedValue(reply({}, code))
    await load()
    expect(job.status.value!.installed).toBe(false)
    expect(job.offline.value).toBe(false)
    await wait(10000)
    expect(statusCalls()).toHaveLength(1)
  })

  it('a later 405 does not undo a status this page has already read', async () => {
    await load()
    fetcher.mockResolvedValue(reply({}, 405))
    job.refresh()
    await flushPromises()
    expect(statusCalls()).toHaveLength(2)
    expect(job.status.value).toEqual(idle)
    expect(job.offline.value).toBe(false)
  })

  it.each([
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))], ['502', () => Promise.resolve(reply({}, 502))],
    ['an HTML answer', () => Promise.resolve(html())], ['405', () => Promise.resolve(reply({}, 405))], ['404', () => Promise.resolve(reply({}, 404))],
  ] as const)('%s while upgrading keeps the last progress and keeps asking', async (_, answer) => {
    fetcher.mockResolvedValueOnce(ok(running)).mockImplementation(answer)
    await load()
    await wait(2000)
    expect([job.offline.value, job.status.value]).toEqual([true, running])
    await wait(2000)
    expect(statusCalls()).toHaveLength(3)
    fetcher.mockResolvedValue(ok(success))
    await wait(2000)
    expect([job.offline.value, job.status.value]).toEqual([false, success])
  })

  it.each([
    ['an empty object', {}], ['an array', []], ['no state', { ...running, state: undefined }], ['no step list', { ...running, steps: null }],
    ['running without a job id', { state: 'running', steps: [] }], ['running with a null job id', { ...running, jobId: null }], ['running with an empty job id', { ...running, jobId: '' }],
  ] as const)('JSON that is not an upgrade status counts as unreachable: %s', async (_, obj) => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockResolvedValueOnce(ok(running)).mockResolvedValue(reply({ success: true, obj }))
    await load()
    await wait(2000)
    expect([job.offline.value, job.status.value, job.jobId.value]).toEqual([true, running, 'job-1'])
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe('job-1')
    fetcher.mockResolvedValue(ok(success))
    await wait(2000)
    expect([job.offline.value, job.status.value]).toEqual([false, success])
  })

  it('JSON that is not an upgrade status leaves the status unknown without a job', async () => {
    fetcher.mockResolvedValue(reply({ success: true, obj: {} }))
    await load()
    await wait(10000)
    expect([job.offline.value, job.status.value]).toEqual([false, null])
    expect(statusCalls()).toHaveLength(1)
  })

  it('an expired session stops polling and keeps the remembered job', async () => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockResolvedValueOnce(ok(running)).mockResolvedValue(login())
    await load()
    await wait(2000)
    expect(redirect.mock.calls).toEqual([['/adminPage/login']])
    expect(job.offline.value).toBe(false)
    await wait(20000)
    expect(statusCalls()).toHaveLength(2)
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe('job-1')
  })

  it('forgets the job after closing the result', async () => {
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    fetcher.mockResolvedValue(ok(success))
    await load({ update: false })
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe('job-1')
    job.dismiss()
    expect(job.jobId.value).toBeNull()
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBeNull()
    // 伺服器還留著上一個結果，再查也不會又變成這次的作業
    job.refresh()
    await flushPromises()
    expect(job.jobId.value).toBeNull()
  })

  it.each(['success', 'stopped', 'rolledBack', 'failed'] as const)('stops polling when the result is there: %s', async state => {
    fetcher.mockResolvedValueOnce(ok(running)).mockResolvedValue(ok({ ...running, state }))
    await load()
    await wait(2000)
    expect(job.status.value!.state).toBe(state)
    expect(job.jobId.value).toBe('job-1')
    await wait(20000)
    expect(statusCalls()).toHaveLength(2)
  })

  it('a failed background read does not hide a result', async () => {
    fetcher.mockResolvedValueOnce(ok(running)).mockResolvedValueOnce(ok(success))
    await load()
    await wait(2000)
    fetcher.mockResolvedValue(reply({}, 502))
    job.refresh()
    await wait(10000)
    expect(statusCalls()).toHaveLength(3)
    expect([job.offline.value, job.status.value, job.jobId.value]).toEqual([false, success, 'job-1'])
  })

  it('remembers a started job and asks for its status at once', async () => {
    await load()
    fetcher.mockResolvedValueOnce(reply({ success: true, obj: { jobId: 'job-1' } }))
    const first = deferred()
    fetcher.mockReturnValueOnce(first.promise)
    await job.start('2.0', 'fake-password-for-test', '000000')
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe('job-1')
    expect(job.jobId.value).toBe('job-1')
    expect(statusCalls()).toHaveLength(2)
    expect(JSON.stringify({ ...localStorage })).not.toContain('fake-password-for-test')
    // 狀態檔還是上一個作業：不是這次的結果，繼續查
    first.resolve(ok(other))
    await flushPromises()
    expect(job.jobId.value).toBe('job-1')
    expect(localStorage.getItem(UPGRADE_JOB_KEY)).toBe('job-1')
    fetcher.mockResolvedValue(ok(running))
    await wait(2000)
    expect(job.status.value).toEqual(running)
    expect(found).not.toHaveBeenCalled()
  })

  it('a start drops the answer of an older request', async () => {
    const old = deferred()
    fetcher.mockReturnValueOnce(old.promise)
    await load()
    fetcher.mockResolvedValueOnce(reply({ success: true, obj: { jobId: 'job-1' } })).mockResolvedValue(ok(running))
    await job.start('2.0', 'x', '')
    await flushPromises()
    expect(signalOf(0).aborted).toBe(true)
    old.resolve(ok(idle))
    await flushPromises()
    expect(job.status.value).toEqual(running)
    await wait(2000)
    expect(statusCalls()).toHaveLength(3)
  })

  it.each([405, 404])('%i right after a start waits for the connection', async code => {
    await load()
    fetcher.mockResolvedValueOnce(reply({ success: true, obj: { jobId: 'job-1' } })).mockResolvedValue(reply({}, code))
    await job.start('2.0', 'x', '')
    await flushPromises()
    expect(job.offline.value).toBe(true)
    expect(job.status.value!.installed).toBe(true)
  })

  it('a refused start remembers nothing', async () => {
    await load()
    fetcher.mockResolvedValueOnce(reply({ success: false, msg: 'Busy' }))
    await expect(job.start('2.0', 'x', '')).rejects.toThrow('Busy')
    expect([job.jobId.value, localStorage.getItem(UPGRADE_JOB_KEY)]).toEqual([null, null])
    expect(statusCalls()).toHaveLength(1)
  })

  it.each([undefined, null, '', 7])('a start answered without a usable job id is an error: %s', async jobId => {
    await load()
    fetcher.mockResolvedValueOnce(reply({ success: true, obj: { jobId } }))
    const error = await job.start('2.0', 'x', '').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).message).toBe('')
    expect([job.jobId.value, localStorage.getItem(UPGRADE_JOB_KEY)]).toEqual([null, null])
    expect(statusCalls()).toHaveLength(1)
  })

  it('reports the new version only when this page saw the upgrade finish', async () => {
    fetcher.mockResolvedValueOnce(ok(running)).mockResolvedValue(ok(success))
    await load()
    expect(job.upgradedTo.value).toBeNull()
    await wait(2000)
    expect(job.upgradedTo.value).toBe('2.0')
    wrapper!.unmount()
    // 重新整理後第一次就是結果：版號照 bootstrap
    localStorage.setItem(UPGRADE_JOB_KEY, 'job-1')
    await load()
    expect(job.status.value).toEqual(success)
    expect(job.upgradedTo.value).toBeNull()
  })

  it.each(['stopped', 'rolledBack', 'failed'] as const)('keeps the old version after %s', async state => {
    fetcher.mockResolvedValueOnce(ok(running)).mockResolvedValue(ok({ ...running, state }))
    await load()
    await wait(2000)
    expect(job.status.value!.state).toBe(state)
    expect(job.upgradedTo.value).toBeNull()
  })

  it('works without storage', async () => {
    const broken = () => { throw new DOMException('denied', 'SecurityError') }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(broken)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(broken)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(broken)
    await load()
    fetcher.mockResolvedValueOnce(reply({ success: true, obj: { jobId: 'job-1' } })).mockResolvedValue(ok(running))
    await job.start('2.0', 'x', '')
    await flushPromises()
    expect(job.status.value).toEqual(running)
    expect(() => job.dismiss()).not.toThrow()
    expect(job.jobId.value).toBeNull()
  })

  it('stops and aborts when the shell goes away', async () => {
    fetcher.mockResolvedValueOnce(ok(running)).mockImplementation(hang)
    await load()
    await wait(2000)
    wrapper!.unmount()
    expect(signalOf(1).aborted).toBe(true)
    await wait(20000)
    expect(statusCalls()).toHaveLength(2)
  })
})
