import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { downloadCloudflare, downloadGeoip, fetchGeoipVersions } from '../api'
import { reloadAt } from '../tabs'
import type { GeoipDbInfo } from '../types'
import GeoipTab from './GeoipTab.vue'

vi.mock('../api', () => ({ downloadGeoip: vi.fn(), downloadCloudflare: vi.fn(), fetchGeoipVersions: vi.fn() }))
vi.mock('../tabs', async (importOriginal) => ({ ...(await importOriginal<typeof import('../tabs')>()), reloadAt: vi.fn() }))
enableAutoUnmount(afterEach)

const info = (key: string, extra: Partial<GeoipDbInfo> = {}): GeoipDbInfo => ({
  key,
  displayName: key === 'asn' ? 'ASN' : key[0].toUpperCase() + key.slice(1),
  version: '2026.12.01',
  exists: true,
  sizeStr: '5 MB',
  filePath: `/home/geoip/${key}.mmdb`,
  lastModifiedStr: '2026-12-01 03:00',
  scheduleTime: '03:00',
  status: 'ok',
  statusReasons: [],
  cloudflare: false,
  ...extra,
})
const infos = (): GeoipDbInfo[] => [
  info('country'),
  info('city', { exists: false, version: null, sizeStr: null, lastModifiedStr: null, status: null, statusReasons: null }),
  info('asn', { status: 'warn', statusReasons: ['<b>x</b>', 'stale'] }),
  info('cloudflare', { displayName: 'Cloudflare IP', cloudflare: true, version: '2026.12.02', filePath: '/home/geoip/realip.conf' }),
]

const hide = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  setMessages({
    'geoipStr.downloadConfirm': 'Manual Download ({0}) ?',
    'geoipStr.scheduleValue': 'Daily {time} (auto)',
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'loading').mockImplementation((() => hide) as never)
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(downloadGeoip).mockResolvedValue()
  vi.mocked(downloadCloudflare).mockResolvedValue()
  vi.mocked(fetchGeoipVersions).mockResolvedValue(infos())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountTab(superAdmin = true, list = infos()) {
  return mount(GeoipTab, { props: { superAdmin, infos: list } })
}
type W = ReturnType<typeof mountTab>
const rows = (w: W) => w.findAll('tbody tr.ant-table-row')
const cells = (w: W, i: number) => rows(w)[i].findAll('td')
const downloads = (w: W) => w.findAll('button[data-action="download"]')
const reverifyBtn = (w: W) => w.get('button[data-action="reverify"]')
const lastConfirm = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]

it('eight columns in order', () => {
  const w = mountTab()
  expect(w.findAll('thead th').map((th) => th.text())).toEqual([
    'geoipStr.database', 'geoipStr.buildDate', 'geoipStr.filePath', 'geoipStr.fileSize',
    'geoipStr.lastModified', 'geoipStr.updateWay', 'geoipStr.status', 'commonStr.operation',
  ])
})

it('four rows in order', () => {
  const w = mountTab()
  expect(rows(w).map((r) => r.findAll('td')[0].text())).toEqual(['Country', 'City', 'ASN', 'Cloudflare IP'])
})

it('cloudflare build date is dash even with version', () => {
  const w = mountTab()
  expect(cells(w, 3)[1].text()).toBe('--')
})

it('build date version or notDownloaded', () => {
  const w = mountTab()
  expect(cells(w, 0)[1].text()).toBe('2026.12.01')
  expect(cells(w, 1)[1].text()).toBe('geoipStr.notDownloaded')
  const path = cells(w, 0)[2].get('span')
  expect(path.text()).toBe('/home/geoip/country.mmdb')
  expect(path.attributes('style')).toContain('word-break: break-all')
  expect(path.attributes('style')).toContain('font-size: 12px')
})

it('size and modified fall back to dashes', () => {
  const w = mountTab()
  expect(cells(w, 0)[3].text()).toBe('5 MB')
  expect(cells(w, 0)[4].text()).toBe('2026-12-01 03:00')
  expect(cells(w, 1)[3].text()).toBe('--')
  expect(cells(w, 1)[4].text()).toBe('--')
})

it('update way replaces time', () => {
  const w = mountTab()
  expect(cells(w, 0)[5].text()).toBe('Daily 03:00 (auto)')
})

it('status badges and reasons are literal', () => {
  const w = mountTab()
  expect(cells(w, 0)[6].get('.geoip-status').text()).toBe('geoipStr.statusOk')
  expect(cells(w, 1)[6].get('.geoip-status').text()).toBe('geoipStr.notDownloaded')
  expect(cells(w, 2)[6].get('.geoip-status').text()).toBe('geoipStr.statusWarn')
  expect(cells(w, 2)[6].findAll('.geoip-reason').map((d) => d.text())).toEqual(['· <b>x</b>', '· stale'])
  expect(cells(w, 2)[6].find('b').exists()).toBe(false)
  expect(cells(w, 0)[6].findAll('.geoip-reason')).toHaveLength(0)
  const noReasons = mountTab(true, [info('asn', { status: 'warn', statusReasons: null })])
  expect(cells(noReasons, 0)[6].text()).toBe('geoipStr.statusWarn')
  expect(cells(noReasons, 0)[6].findAll('.geoip-reason')).toHaveLength(0)
})

it('download confirm text and cancel sends nothing', async () => {
  const w = mountTab()
  await downloads(w)[0].trigger('click')
  expect(lastConfirm().content).toBe('Manual Download (country) ?')
  await downloads(w)[3].trigger('click')
  expect(lastConfirm().content).toBe('Manual Download (Cloudflare) ?')
  await flushPromises()
  expect(downloadGeoip).not.toHaveBeenCalled()
  expect(downloadCloudflare).not.toHaveBeenCalled()
  expect(message.loading).not.toHaveBeenCalled()
})

it('download busy disables five buttons and shows downloading', async () => {
  vi.mocked(downloadGeoip).mockReturnValue(new Promise(() => {}))
  const w = mountTab()
  await downloads(w)[1].trigger('click')
  await lastConfirm().onOk!()
  await flushPromises()
  expect(downloadGeoip).toHaveBeenCalledWith('city')
  expect(message.loading).toHaveBeenCalledWith('geoipStr.downloading', 0)
  expect(downloads(w)).toHaveLength(4)
  for (const b of downloads(w)) expect(b.attributes('disabled')).toBeDefined()
  expect(reverifyBtn(w).attributes('disabled')).toBeDefined()
})

it('download success reloads at geoip after one second', async () => {
  vi.useFakeTimers()
  const w = mountTab()
  await downloads(w)[0].trigger('click')
  await lastConfirm().onOk!()
  await flushPromises()
  expect(message.success).toHaveBeenCalledWith('geoipStr.downloadSuccess')
  expect(hide).toHaveBeenCalled()
  vi.advanceTimersByTime(999)
  expect(reloadAt).toHaveBeenCalledTimes(0)
  vi.advanceTimersByTime(1)
  expect(reloadAt).toHaveBeenCalledTimes(1)
  expect(reloadAt).toHaveBeenCalledWith('geoip')
})

it('download failure shows literal msg and no reload', async () => {
  vi.useFakeTimers()
  vi.mocked(downloadGeoip).mockRejectedValue(new ApiError('X<b>1</b>'))
  const w = mountTab()
  await downloads(w)[0].trigger('click')
  await lastConfirm().onOk!()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('X<b>1</b>')
  expect(hide).toHaveBeenCalled()
  vi.advanceTimersByTime(5000)
  expect(reloadAt).not.toHaveBeenCalled()
  for (const b of downloads(w)) expect(b.attributes('disabled')).toBeUndefined()
  expect(reverifyBtn(w).attributes('disabled')).toBeUndefined()
})

it('network error shows downloadFail', async () => {
  const w = mountTab()
  for (const err of [new ApiError('', 500), new TypeError('Failed to fetch')]) {
    vi.mocked(downloadGeoip).mockRejectedValueOnce(err)
    await downloads(w)[0].trigger('click')
    await lastConfirm().onOk!()
    await flushPromises()
    expect(message.error).toHaveBeenLastCalledWith('geoipStr.downloadFail')
  }
  expect(message.error).toHaveBeenCalledTimes(2)
  expect(reloadAt).not.toHaveBeenCalled()
})

it('cloudflare row uses downloadCloudflare', async () => {
  vi.useFakeTimers()
  const w = mountTab()
  await downloads(w)[3].trigger('click')
  await lastConfirm().onOk!()
  await flushPromises()
  expect(downloadCloudflare).toHaveBeenCalledTimes(1)
  expect(downloadGeoip).not.toHaveBeenCalled()
  vi.advanceTimersByTime(999)
  expect(reloadAt).toHaveBeenCalledTimes(0)
  vi.advanceTimersByTime(1)
  expect(reloadAt).toHaveBeenCalledTimes(1)
  expect(reloadAt).toHaveBeenCalledWith('geoip')
})

it('reverify updates rows without reload', async () => {
  const fresh = infos()
  fresh[1] = info('city', { version: '2026.12.10' })
  vi.mocked(fetchGeoipVersions).mockResolvedValue(fresh)
  const w = mountTab()
  await reverifyBtn(w).trigger('click')
  await flushPromises()
  expect(message.loading).toHaveBeenCalledWith('geoipStr.reverifying', 0)
  expect(hide).toHaveBeenCalled()
  expect(cells(w, 1)[1].text()).toBe('2026.12.10')
  expect(cells(w, 1)[6].text()).toBe('geoipStr.statusOk')
  expect(reloadAt).not.toHaveBeenCalled()
})

it('reverify failure shows errorInfo', async () => {
  vi.mocked(fetchGeoipVersions).mockRejectedValue(new ApiError('', 500))
  const w = mountTab()
  await reverifyBtn(w).trigger('click')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(hide).toHaveBeenCalled()
  expect(rows(w)).toHaveLength(4)
  expect(reloadAt).not.toHaveBeenCalled()
})

it('restricted hides download buttons keeps reverify', async () => {
  const w = mountTab(false)
  expect(downloads(w)).toHaveLength(0)
  expect(w.findAll('thead th')).toHaveLength(8)
  expect(reverifyBtn(w).text()).toBe('geoipStr.reverifyAll')
  await reverifyBtn(w).trigger('click')
  await flushPromises()
  expect(fetchGeoipVersions).toHaveBeenCalledTimes(1)
})
