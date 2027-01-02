import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchMailSetting, fetchNginxStatus } from '../../shared/mail'
import { fetchPage } from './api'
import AdminPage from './AdminPage.vue'

vi.mock('./api', () => ({ fetchPage: vi.fn() }))
vi.mock('../../shared/mail', async original => ({
  ...await original<typeof import('../../shared/mail')>(), fetchMailSetting: vi.fn(), fetchNginxStatus: vi.fn(),
}))

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.unstubAllGlobals()
  // jsdom 沒有這個函式，由個別測試補上
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  window.location.hash = ''
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.mocked(fetchMailSetting).mockResolvedValue({
    mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_passSet: true,
  })
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'ops@b.c', monitor: true })
  vi.mocked(fetchPage).mockResolvedValue({
    records: [{ id: 'test', name: 'Test Account', auth: false, keySet: false, self: false, api: false, type: 1 }],
    count: 1,
    curr: 1,
    limit: 10,
    projectName: 'Test Brand',
    brandLogoSet: false,
  })
})

const mountPage = () => mount(AdminPage, { attachTo: document.body, global: { stubs: { AiSettingCard: true } } })

it('gets the brand from the same pageData request as the accounts', async () => {
  const wrapper = mountPage()
  await flushPromises()
  expect(wrapper.get('#logoPreview').text()).toBe('Test Brand')
  expect(wrapper.get('#account-panel tbody tr').text()).toContain('Test Account')
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith({ curr: 1 })
})

it('shows the SMTP card first', async () => {
  const wrapper = mountPage()
  await flushPromises()
  expect(wrapper.get('.settings-cards').element.firstElementChild!.id).toBe('smtp-card')
  expect(wrapper.get('.settings-cards').element.children).toHaveLength(3)
})

it('scrolls to the SMTP card and focuses it when the URL has #smtp-card', async () => {
  const scrolled: Element[] = []
  Element.prototype.scrollIntoView = function () { scrolled.push(this) }
  window.location.hash = '#smtp-card'
  mountPage()
  await flushPromises()
  const card = document.getElementById('smtp-card')!
  expect(document.activeElement).toBe(card)
  expect(scrolled).toEqual([card])
})

it('still goes to the SMTP card when the page loads on the second try', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  window.location.hash = '#smtp-card'
  vi.mocked(fetchPage).mockRejectedValueOnce(new Error('offline'))
  const wrapper = mountPage()
  await flushPromises()
  expect(document.getElementById('smtp-card')).toBeNull()
  await wrapper.get('.ant-alert-error button').trigger('click')
  await flushPromises()
  expect(document.activeElement).toBe(document.getElementById('smtp-card'))
})

it('leaves the focus alone without the hash', async () => {
  mountPage()
  await flushPromises()
  expect(document.activeElement).toBe(document.body)
})
