import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchPage } from './api'
import AdminPage from './AdminPage.vue'

vi.mock('./api', () => ({ fetchPage: vi.fn() }))

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

it('gets the brand from the same pageData request as the accounts', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.mocked(fetchPage).mockResolvedValue({
    records: [{ id: 'test', name: 'Test Account', auth: false, keySet: false, self: false, api: false, type: 1 }],
    count: 1,
    curr: 1,
    limit: 10,
    projectName: 'Test Brand',
    brandLogoSet: false,
  })
  const wrapper = mount(AdminPage, { global: { stubs: { AiSettingCard: true } } })
  await flushPromises()
  expect(wrapper.get('#logoPreview').text()).toBe('Test Brand')
  expect(wrapper.get('#account-panel tbody tr').text()).toContain('Test Account')
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith({ curr: 1 })
})
