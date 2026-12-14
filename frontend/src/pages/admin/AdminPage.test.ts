import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchPage } from './api'
import AdminPage from './AdminPage.vue'

vi.mock('./api', () => ({ fetchPage: vi.fn() }))

enableAutoUnmount(afterEach)

it('gets the brand from the same pageData request as the accounts', async () => {
  vi.mocked(fetchPage).mockResolvedValue({ records: [], count: 0, curr: 1, limit: 10, projectName: 'Test Brand', brandLogoSet: false })
  const wrapper = mount(AdminPage, { global: { stubs: { AiSettingCard: true } } })
  await flushPromises()
  expect(wrapper.get('#logoPreview').text()).toBe('Test Brand')
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith({ curr: 1 })
})
