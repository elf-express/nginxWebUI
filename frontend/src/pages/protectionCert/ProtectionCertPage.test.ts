import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchPageData, fetchRole } from './api'
import ProtectionCertPage from './ProtectionCertPage.vue'
import type { PageData } from './types'

vi.mock('./api', () => ({ fetchPageData: vi.fn(), fetchRole: vi.fn() }))
enableAutoUnmount(afterEach)

const mounts = vi.hoisted(() => ({ geoip: 0, geo: 0 }))
const GeoipStub = defineComponent({
  name: 'GeoipTab',
  props: { superAdmin: Boolean, infos: Array },
  setup() { mounts.geoip++ },
  template: '<div class="geoip-stub">{{ superAdmin }}:{{ infos.length }}</div>',
})
const GeoStub = defineComponent({
  name: 'GeoTab',
  props: { superAdmin: Boolean },
  setup() { mounts.geo++ },
  template: '<div class="geo-stub">{{ superAdmin }}</div>',
})

const pageData = (): PageData => ({
  geoipDbInfos: [
    { key: 'country', displayName: 'Country', exists: true, filePath: '/c', scheduleTime: '03:00' },
    { key: 'cloudflare', displayName: 'Cloudflare IP', exists: false, filePath: '/r', scheduleTime: '03:00', cloudflare: true },
  ],
  blackList: [],
  whiteList: [],
  asnSourceUrls: { lens: 'l', meta: 'm', blocks: 'b', tools: 't' },
})
const replace = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  mounts.geoip = 0
  mounts.geo = 0
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.mocked(fetchRole).mockResolvedValue({ superAdmin: true })
  vi.mocked(fetchPageData).mockResolvedValue(pageData())
  history.replaceState(null, '', '/adminPage/protectionCert?spa=1')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountPage(hash = '') {
  history.replaceState(null, '', `/adminPage/protectionCert?spa=1${hash}`)
  const spy = vi.spyOn(history, 'replaceState')
  const page = mount(ProtectionCertPage, { global: { stubs: { GeoipTab: GeoipStub, GeoTab: GeoStub } } })
  await flushPromises()
  return { page, spy }
}
type Page = Awaited<ReturnType<typeof mountPage>>['page']
const tabs = (page: Page) => page.findAll('.ant-tabs-tab')
const activeTab = (page: Page) => page.get('.ant-tabs-tab-active').text()
const clickTab = async (page: Page, index: number) => {
  await tabs(page)[index].get('.ant-tabs-tab-btn').trigger('click')
  await flushPromises()
}
const activePane = (page: Page) => page.get('.ant-tabs-tabpane-active')

it('h1 and six tabs in order', async () => {
  const { page } = await mountPage()
  expect(page.get('h1').text()).toBe('menuStr.protectionCert')
  expect(tabs(page).map((tab) => tab.text())).toEqual([
    'geoipStr.title', 'denyAllowStr.blackTab', 'denyAllowStr.whiteTab', 'geoStr.title', 'asnStr.title', 'menuStr.cert',
  ])
  expect(activeTab(page)).toBe('geoipStr.title')
  expect(page.get('.geoip-stub').text()).toBe('true:2')
})

it('loads role and pageData together', async () => {
  vi.mocked(fetchRole).mockReturnValue(new Promise(() => {}))
  const { page } = await mountPage()
  expect(fetchRole).toHaveBeenCalledTimes(1)
  expect(fetchPageData).toHaveBeenCalledTimes(1)
  expect(page.find('.ant-tabs').exists()).toBe(false)
})

it('initial tab from hash without replaceState', async () => {
  const { page, spy } = await mountPage('#asn')
  expect(activeTab(page)).toBe('asnStr.title')
  expect(spy).toHaveBeenCalledTimes(0)
  expect(location.hash).toBe('#asn')
})

it('unknown hash keeps url', async () => {
  const { page, spy } = await mountPage('#foo')
  expect(activeTab(page)).toBe('geoipStr.title')
  expect(spy).toHaveBeenCalledTimes(0)
  expect(location.hash).toBe('#foo')
})

it('switching tab writes hash keeping search', async () => {
  const { page, spy } = await mountPage()
  await clickTab(page, 5)
  expect(activeTab(page)).toBe('menuStr.cert')
  expect(spy).toHaveBeenCalledTimes(1)
  expect(location.pathname + location.search + location.hash).toBe('/adminPage/protectionCert?spa=1#cert')
})

it('hashchange switches tab', async () => {
  const { page } = await mountPage()
  history.replaceState(null, '', '/adminPage/protectionCert?spa=1#geo')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await flushPromises()
  expect(activeTab(page)).toBe('geoStr.title')
  page.unmount()
  history.replaceState(null, '', '/adminPage/protectionCert?spa=1#deny')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await flushPromises()
  expect(location.hash).toBe('#deny')
})

it('hashchange to unknown hash keeps url', async () => {
  const { page, spy } = await mountPage('#cert')
  expect(activeTab(page)).toBe('menuStr.cert')
  location.hash = '#foo'
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await flushPromises()
  expect(activeTab(page)).toBe('geoipStr.title')
  expect(spy).not.toHaveBeenCalled()
  expect(location.href.endsWith('#foo')).toBe(true)
})

it('pageData 404 falls back to legacy', async () => {
  vi.mocked(fetchPageData).mockRejectedValue(new ApiError('', 404))
  const fake = { pathname: '/adminPage/protectionCert', search: '?spa=1', replace }
  vi.stubGlobal('window', Object.create(window, { location: { value: fake } }))
  await mountPage()
  expect(replace).toHaveBeenCalledTimes(1)
  expect(replace.mock.calls[0][0]).toBe('/adminPage/protectionCert?spa=1&legacy=1')
})

it('pageData 500 shows load error and reload recovers', async () => {
  vi.mocked(fetchPageData).mockRejectedValueOnce(new ApiError('', 500))
  const { page } = await mountPage()
  expect(replace).not.toHaveBeenCalled()
  expect(page.text()).toContain('spaStr.loadFailed')
  expect(page.find('.ant-tabs').exists()).toBe(false)
  await page.findAll('button').find((b) => b.text() === 'spaStr.reload')!.trigger('click')
  await flushPromises()
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  expect(fetchRole).toHaveBeenCalledTimes(2)
  expect(page.text()).not.toContain('spaStr.loadFailed')
  expect(tabs(page)).toHaveLength(6)
})

it('role failure shows load error', async () => {
  vi.mocked(fetchRole).mockRejectedValue(new ApiError('', 500))
  const { page } = await mountPage()
  expect(replace).not.toHaveBeenCalled()
  expect(page.text()).toContain('spaStr.loadFailed')
  expect(page.find('.ant-tabs').exists()).toBe(false)
})

it('read only notice for restricted only', async () => {
  const { page } = await mountPage()
  expect(page.find('.pc-readonly').exists()).toBe(false)
  vi.mocked(fetchRole).mockResolvedValue({ superAdmin: false })
  const restricted = (await mountPage()).page
  expect(restricted.get('.pc-readonly').text()).toBe('spaStr.readOnly')
  expect(restricted.get('.pc-readonly').classes()).toContain('ant-alert-info')
  expect(restricted.get('.geoip-stub').text()).toBe('false:2')
})

it('legacy tabs show link', async () => {
  const { page } = await mountPage()
  for (const index of [1, 2, 4, 5]) {
    await clickTab(page, index)
    const link = activePane(page).get('a.pc-legacy-link')
    expect(link.attributes('href')).toBe('/adminPage/protectionCert?legacy=1')
    expect(activePane(page).find('button').exists()).toBe(false)
  }
  await clickTab(page, 3)
  expect(activePane(page).get('.geo-stub').text()).toBe('true')
})

it('tab content mounts on first show only', async () => {
  const { page } = await mountPage()
  expect(mounts.geoip).toBe(1)
  expect(mounts.geo).toBe(0)
  await clickTab(page, 3)
  expect(mounts.geo).toBe(1)
  await clickTab(page, 0)
  await clickTab(page, 3)
  expect(mounts.geo).toBe(1)
  expect(mounts.geoip).toBe(1)
})
