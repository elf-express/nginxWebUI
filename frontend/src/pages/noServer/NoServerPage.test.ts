import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../../shared/i18n'
import { loadLoginPage, loginState } from '../login/state'
import NoServerPage from './NoServerPage.vue'

const { bootstrap } = vi.hoisted(() => ({ bootstrap: vi.fn() }))
vi.mock('../../shared/bootstrap', () => ({ bootstrap }))

const messages = { 'commonStr.error': '錯誤', 'loginStr.remoteError': '無法連線到遠端服務' }

beforeEach(() => {
  setMessages(messages)
  loginState.data = { initialized: true, lang: 'zh_TW', ssoConfigured: false, messages }
})
afterEach(() => {
  setMessages({})
  loginState.data = null
})

it('renders warning result without buttons', () => {
  const wrapper = mount(NoServerPage)

  const result = wrapper.get('.ant-result.ant-result-warning')
  expect(result.get('h1').text()).toBe('錯誤')
  expect(result.text()).toContain('無法連線到遠端服務')
  expect(wrapper.findAll('button')).toHaveLength(0)
  expect(wrapper.findAll('a')).toHaveLength(0)
})

it('entry mounts the page with the page data loader', async () => {
  await import('./main')

  expect(bootstrap.mock.calls).toEqual([[NoServerPage, '#app', undefined, loadLoginPage]])
})
