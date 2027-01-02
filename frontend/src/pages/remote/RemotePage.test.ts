/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import HaStatusPanel from './HaStatusPanel.vue'
import RemotePage from './RemotePage.vue'
import { disableHa, fetchHaStatus } from './haApi'
import type { HaStatus } from './types'

vi.mock('./haApi')
const off: HaStatus = {
  enabled: false, role: null, vip: null, peerId: null, peerIp: null, selfIp: null, mailMissing: true, state: null,
  hostFresh: null, vipHere: null, superAdmin: true, configSame: null, certPushPending: false, firstCertPending: false,
  applyPending: [], changed: [], localChanged: false,
}
const on: HaStatus = {
  ...off, enabled: true, role: 'master', vip: '192.0.2.100', peerId: 's2', peerIp: '192.0.2.12', selfIp: '192.0.2.11',
  mailMissing: false, state: 'MASTER', hostFresh: true, vipHere: true, configSame: 'same',
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true },
}
const different: HaStatus = { ...on, configSame: 'different' }
/** 送出要求、等第二台確認；欄位照 HaRequestService.status */
const waiting = { ...off, phase: 'pending', request: { standbyIp: '192.0.2.12', remainingSeconds: 1800 } } as HaStatus

const fetcher = vi.fn<(url: string) => Promise<Response>>()
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  // 只換輪詢用的計時器，ant 與 flushPromises 照常
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  // 列表的端點照舊有回應；頁面去讀的話就會畫出列表
  fetcher.mockImplementation(async url => Response.json(url.endsWith('/allTable') ? []
    : { success: true, obj: url.endsWith('/ha/status') ? on : { superAdmin: true, projectVersion: 'v', startCmds: [], stopCmds: [] } }))
  vi.stubGlobal('fetch', fetcher)
  document.body.innerHTML = ''
  setMessages({})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Modal.destroyAll()
})

async function show(status: HaStatus) {
  vi.mocked(fetchHaStatus).mockResolvedValue(status)
  return render()
}
async function render() {
  const w = mount(RemotePage, { attachTo: document.body })
  await flushPromises()
  return {
    w,
    panel: w.getComponent(HaStatusPanel),
    async wait(seconds: number) {
      vi.advanceTimersByTime(seconds * 1000)
      await flushPromises()
    },
  }
}
const reads = () => vi.mocked(fetchHaStatus).mock.calls.length
/** 下一次讀取停在等待中，由測試決定何時有結果 */
function pendingRead() {
  let resolve!: (status: HaStatus) => void
  vi.mocked(fetchHaStatus).mockReturnValueOnce(new Promise(yes => { resolve = yes }))
  return async (status: HaStatus) => {
    resolve(status)
    await flushPromises()
  }
}

it('page title is the failover name', async () => {
  const file = readFileSync(resolve(process.cwd(), '../src/main/resources/messages_zh_TW.properties'), 'latin1')
  const title = /^menuStr\.remote\s*=\s*(.*)$/m.exec(file)![1].trim()
  setMessages({ 'menuStr.remote': title.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) })
  const { w } = await show(off)
  expect(w.get('h1').text()).toBe('Nginx 主備設定')
})

const REMOVED_ACTIONS = ['add-remote', 'add-group', 'cmd', 'asyc', 'change', 'see-conf', 'edit', 'del', 'ha-enable']
it.each<[string, HaStatus]>([
  ['not enabled', off],
  ['waiting for the other node', waiting],
  ['enabled', on],
  ['restricted admin', { ...on, superAdmin: false }],
])('only the failover panel is shown: %s', async (_, status) => {
  const { w, panel } = await show(status)
  expect(panel.props('status')).toEqual(status)
  expect(w.find('table').exists()).toBe(false)
  expect(w.find('.spa-toolbar').exists()).toBe(false)
  expect(w.findAll('[data-action]').map(el => el.attributes('data-action')).filter(name => REMOVED_ACTIONS.includes(name!))).toEqual([])
  expect(w.text()).not.toContain('remoteStr.asycSelect')
})
it('restricted admin sees the status but cannot disable it', async () => {
  const { w, panel } = await show({ ...on, superAdmin: false })
  expect(panel.text()).toContain('192.0.2.100')
  expect(w.find('[data-action="ha-disable"]').exists()).toBe(false)
})
it('only calls the failover endpoints', async () => {
  const actual = await vi.importActual<typeof import('./haApi')>('./haApi')
  vi.mocked(fetchHaStatus).mockImplementation(actual.fetchHaStatus)
  const { panel, wait } = await render()
  expect(panel.props('status')).toEqual(on)
  await wait(30)
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/adminPage/remote/ha/status'))
})

it('previous status only advances on success', async () => {
  const { panel, wait } = await show(different)
  expect(panel.props()).toMatchObject({ status: different, prev: null })
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  await wait(30)
  expect(panel.props()).toMatchObject({ status: different, prev: null })
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  await wait(30)
  expect(panel.props()).toMatchObject({ status: on, prev: different })
})
it('disabling keeps its result and rereads the status', async () => {
  const { w, panel } = await show(on)
  vi.mocked(disableHa).mockResolvedValue({})
  await w.get('[data-action="ha-disable"]').trigger('click')
  await flushPromises()
  vi.mocked(fetchHaStatus).mockResolvedValue(off)
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
  expect(disableHa).toHaveBeenCalledOnce()
  expect(reads()).toBe(2)
  expect(panel.props('status')).toEqual(off)
  expect(panel.text()).toContain('remoteStr.haDisabled')
})
it.each(['before', 'after'])('status requested before disabling is dropped when it arrives %s the new one', async order => {
  const { panel, wait } = await show(on)
  const finishOld = pendingRead()
  await wait(30)
  const finishNew = pendingRead()
  panel.vm.$emit('changed')
  await flushPromises()
  expect(reads()).toBe(3)
  if (order === 'after') await finishNew(off)
  await finishOld(different)
  expect(panel.props('status')).toEqual(order === 'after' ? off : on)
  if (order === 'before') await finishNew(off)
  expect(panel.props('status')).toEqual(off)
})

it('active pair is reread every 30 seconds', async () => {
  const { wait } = await show(on)
  await wait(29)
  expect(reads()).toBe(1)
  await wait(1)
  expect(reads()).toBe(2)
  await wait(30)
  expect(reads()).toBe(3)
})
it('polling starts once enabled and stops once disabled', async () => {
  const { panel, wait } = await show(off)
  await wait(300)
  expect(reads()).toBe(1)
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  panel.vm.$emit('changed')
  await flushPromises()
  await wait(30)
  expect(reads()).toBe(3)
  vi.mocked(fetchHaStatus).mockResolvedValue(off)
  panel.vm.$emit('changed')
  await flushPromises()
  await wait(300)
  expect(reads()).toBe(4)
})
it('polling skips a round while the last read is pending', async () => {
  const { wait } = await show(on)
  const finish = pendingRead()
  await wait(30)
  await wait(60)
  expect(reads()).toBe(2)
  await finish(on)
  await wait(30)
  expect(reads()).toBe(3)
})
it('polling stops when leaving the page', async () => {
  const { w, wait } = await show(on)
  await wait(30)
  w.unmount()
  await wait(300)
  expect(reads()).toBe(2)
})

it('failed status read shows only in the panel', async () => {
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  const { w, panel } = await render()
  expect(panel.props()).toMatchObject({ status: null, loadError: true })
  expect(panel.text()).toContain('remoteStr.haLoadError')
  expect(w.text()).not.toContain('spaStr.loadFailed')
})
it('failed poll keeps the last status, keeps polling and clears the error only on success', async () => {
  const { panel, wait } = await show(on)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  await wait(30)
  expect(panel.props()).toMatchObject({ status: on, loadError: true })
  const finish = pendingRead()
  await wait(30)
  expect(reads()).toBe(3)
  expect(panel.props('loadError')).toBe(true)
  await finish(on)
  expect(panel.props('loadError')).toBe(false)
})
it('expired session does not show a status error', async () => {
  const { panel, wait } = await show(on)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new SessionExpiredError())
  await wait(30)
  expect(reads()).toBe(2)
  expect(panel.props()).toMatchObject({ status: on, loadError: false })
})
