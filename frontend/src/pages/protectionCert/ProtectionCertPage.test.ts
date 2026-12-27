import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { fetchAsnProfile, fetchCertPage, fetchPageData, fetchRole } from './api'
import ProtectionCertPage from './ProtectionCertPage.vue'
import AsnTab from './tabs/AsnTab.vue'
import CertTab from './tabs/CertTab.vue'
import DenyAllowTab from './tabs/DenyAllowTab.vue'
import type { PageData } from './types'

vi.mock('./api', () => ({ fetchPageData: vi.fn(), fetchRole: vi.fn(), fetchAsnProfile: vi.fn(), fetchCertPage: vi.fn() }))
vi.mock('../../shared/loadFailure')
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
  blackList: [{ id: 'b1', name: 'black-1', ipCount: 2 }],
  whiteList: [{ id: 'w1', name: 'white-1', ipCount: 1 }, { id: 'w2', name: 'white-2', ipCount: 3 }],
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
  // ASN 分頁停在讀檔位：它自己的行為由 AsnTab.test.ts 驗
  vi.mocked(fetchAsnProfile).mockReturnValue(new Promise(() => {}))
  // 憑證分頁停在讀列表：它自己的行為由 CertTab.test.ts 驗
  vi.mocked(fetchCertPage).mockReturnValue(new Promise(() => {}))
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

function fakeLocation() {
  const fake = { pathname: '/adminPage/protectionCert', search: '?spa=1', replace }
  vi.stubGlobal('window', Object.create(window, { location: { value: fake } }))
}

it('pageData 404 on a remote node shows node outdated', async () => {
  fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const { page } = await mountPage()
  expect(page.get('.ant-alert-error').text()).toContain('OUTDATED')
  expect(page.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(page.text()).not.toContain('spaStr.loadFailed')
  expect(replace).not.toHaveBeenCalled()
  expect(fetchPageData).toHaveBeenCalledTimes(1)
  await page.get('.ant-alert-error button').trigger('click')
  await flushPromises()
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  expect(page.text()).not.toContain('OUTDATED')
  expect(tabs(page)).toHaveLength(6)
})

it('pageData 404 on local shows load error', async () => {
  fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue(null)
  vi.mocked(fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const { page } = await mountPage()
  expect(page.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(page.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(replace).not.toHaveBeenCalled()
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

it.each([true, false])('cert tab renders CertTab (superAdmin %s)', async (superAdmin) => {
  vi.mocked(fetchRole).mockResolvedValue({ superAdmin })
  const { page } = await mountPage('#cert')
  expect(activeTab(page)).toBe('menuStr.cert')
  const found = page.findAllComponents(CertTab)
  expect(found).toHaveLength(1)
  expect(activePane(page).element.contains(found[0].element)).toBe(true)
  expect(found[0].props()).toEqual({ superAdmin })
  expect(page.find('a[href*="legacy=1"]').exists()).toBe(false)
})

it('tab content mounts on first show only', async () => {
  const { page } = await mountPage()
  expect(mounts.geoip).toBe(1)
  expect(mounts.geo).toBe(0)
  await clickTab(page, 3)
  expect(mounts.geo).toBe(1)
  expect(activePane(page).get('.geo-stub').text()).toBe('true')
  await clickTab(page, 0)
  await clickTab(page, 3)
  expect(mounts.geo).toBe(1)
  expect(mounts.geoip).toBe(1)
})

it.each([true, false])('deny allow asn tabs mount real components (superAdmin %s)', async (superAdmin) => {
  vi.mocked(fetchRole).mockResolvedValue({ superAdmin })
  const { page } = await mountPage('#deny')
  const data = pageData()
  const inPane = <T extends typeof DenyAllowTab | typeof AsnTab>(tab: T) => {
    const found = page.findAllComponents(tab).filter((c) => activePane(page).element.contains(c.element))
    expect(found).toHaveLength(1)
    expect(activePane(page).find('a[href*="legacy=1"]').exists()).toBe(false)
    return found[0]
  }
  expect(inPane(DenyAllowTab).props()).toEqual({ type: 'deny', rows: data.blackList, superAdmin })
  await clickTab(page, 2)
  expect(inPane(DenyAllowTab).props()).toEqual({ type: 'allow', rows: data.whiteList, superAdmin })
  await clickTab(page, 4)
  expect(inPane(AsnTab).props()).toEqual({ sourceUrls: data.asnSourceUrls, superAdmin })
})

const listTab = (page: Page, type: 'deny' | 'allow') =>
  page.findAllComponents(DenyAllowTab).find((tab) => tab.props('type') === type)!
const reloadFrom = (page: Page, type: 'deny' | 'allow' = 'deny') => listTab(page, type).vm.$emit('reload-page-data')
const withBlack = (name: string): PageData => ({ ...pageData(), blackList: [{ id: 'n', name, ipCount: 1 }] })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

it.each(['deny', 'allow'] as const)('reload-page-data refetches page data (%s)', async (type) => {
  const { page } = await mountPage(`#${type}`)
  const next = {
    ...pageData(),
    blackList: [{ id: 'b9', name: 'black-9', ipCount: 9 }],
    whiteList: [{ id: 'w9', name: 'white-9', ipCount: 9 }],
  }
  vi.mocked(fetchPageData).mockResolvedValueOnce(next)
  reloadFrom(page, type)
  await flushPromises()
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  expect(fetchRole).toHaveBeenCalledTimes(1)
  expect(listTab(page, type).props('rows')).toEqual(type === 'deny' ? next.blackList : next.whiteList)
  expect(page.get('.ant-tabs-tab-active').text()).toBe(type === 'deny' ? 'denyAllowStr.blackTab' : 'denyAllowStr.whiteTab')
  expect(location.hash).toBe(`#${type}`)
})

it.each([
  ['500', new ApiError('', 500), 'commonStr.errorInfo'],
  ['server message', new ApiError('E616', 200), 'E616'],
  ['404', new ApiError('', 404), 'commonStr.errorInfo'],
])('reload-page-data failure keeps data and notifies (%s)', async (_, error, text) => {
  const { page } = await mountPage('#deny')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const notify = vi.spyOn(message, 'error').mockImplementation(() => undefined as never)
  // 換成假的 location：重讀遇到缺端點時也不能整頁跳走
  const fake = { pathname: '/adminPage/protectionCert', search: '?spa=1', replace }
  vi.stubGlobal('window', Object.create(window, { location: { value: fake } }))
  vi.mocked(fetchPageData).mockRejectedValueOnce(error)
  reloadFrom(page)
  await flushPromises()
  expect(notify.mock.calls).toEqual([[text]])
  expect(replace).not.toHaveBeenCalled()
  expect(page.text()).not.toContain('spaStr.loadFailed')
  expect(listTab(page, 'deny').props('rows')).toEqual(pageData().blackList)
})

it('only the last reload-page-data result is used', async () => {
  const { page } = await mountPage('#deny')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const notify = vi.spyOn(message, 'error').mockImplementation(() => undefined as never)
  const [first, second, third] = [deferred<PageData>(), deferred<PageData>(), deferred<PageData>()]
  for (const request of [first, second, third]) {
    vi.mocked(fetchPageData).mockReturnValueOnce(request.promise)
    reloadFrom(page)
  }
  third.resolve(withBlack('newest'))
  await flushPromises()
  expect(listTab(page, 'deny').props('rows')).toEqual(withBlack('newest').blackList)
  first.resolve(withBlack('stale'))
  second.reject(new ApiError('', 500))
  await flushPromises()
  expect(listTab(page, 'deny').props('rows')).toEqual(withBlack('newest').blackList)
  expect(notify).not.toHaveBeenCalled()
})

it('reload-page-data after unmount does nothing', async () => {
  const { page } = await mountPage('#deny')
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const notify = vi.spyOn(message, 'error').mockImplementation(() => undefined as never)
  const request = deferred<PageData>()
  vi.mocked(fetchPageData).mockReturnValueOnce(request.promise)
  reloadFrom(page)
  page.unmount()
  request.reject(new ApiError('', 500))
  await flushPromises()
  expect(notify).not.toHaveBeenCalled()
  expect(logged).not.toHaveBeenCalled()
})
