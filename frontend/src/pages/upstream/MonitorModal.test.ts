import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { sendTestMail } from '../../shared/mail'
import { fetchMonitorSetting, saveMonitorSetting } from './api'
import MonitorModal from './MonitorModal.vue'

vi.mock('./api', () => ({ fetchMonitorSetting: vi.fn(), saveMonitorSetting: vi.fn() }))
vi.mock('../../shared/mail', async importOriginal => ({ ...await importOriginal<typeof import('../../shared/mail')>(), sendTestMail: vi.fn() }))
vi.mock('../../shared/confirm', () => ({ confirmAction: (_key: string, onOk: () => Promise<void>) => { void onOk() } }))
enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(message, 'error').mockImplementation(vi.fn() as never)
  vi.spyOn(message, 'warning').mockImplementation(vi.fn() as never)
  vi.spyOn(message, 'success').mockImplementation(vi.fn() as never)
  setMessages({
    'commonStr.ok': '確定', 'commonStr.close': '關閉', 'commonStr.submit': '提交', 'remoteStr.testMail': 'TESTMAIL',
    'remoteStr.emailTips': 'EMAILTIPS', 'remoteStr.sendSuccess': 'SENT', 'commonStr.errorInfo': '發生錯誤',
  })
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: 'a@b.c', upstreamMonitor: 'true' })
  vi.mocked(saveMonitorSetting).mockResolvedValue()
  vi.mocked(sendTestMail).mockResolvedValue()
})
const label = (el: Element) => el.textContent!.replace(/\s/g, '')
async function open() {
  const wrapper = mount(MonitorModal, { props: { open: true } })
  await flushPromises()
  return wrapper
}
const mail = () => document.getElementById('monitor-mail') as HTMLInputElement
const testButton = () => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal button')].find(b => label(b) === 'TESTMAIL')!
async function typeMail(value: string) {
  mail().value = value
  mail().dispatchEvent(new Event('input'))
  await flushPromises()
}

it('footer shows ok and close', async () => {
  await open()
  expect(mail().value).toBe('a@b.c')
  expect([...document.querySelectorAll('.ant-modal-footer button')].map(label)).toEqual(['確定', '關閉'])
})

it('load failure notifies and closes', async () => {
  vi.mocked(fetchMonitorSetting).mockRejectedValue(new ApiError('無接口權限'))
  const wrapper = await open()
  expect(message.error).toHaveBeenCalledWith('無接口權限')
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(document.querySelector('.ant-modal')).toBeNull()
})

it('test mail without at sign warns and sends nothing', async () => {
  await open()
  await typeMail('nobody')
  testButton().click()
  await flushPromises()
  expect(message.warning).toHaveBeenCalledWith('EMAILTIPS')
  expect(sendTestMail).not.toHaveBeenCalled()
})

it('test mail success and failure', async () => {
  await open()
  testButton().click()
  await flushPromises()
  expect(sendTestMail).toHaveBeenCalledWith('a@b.c')
  expect(message.success).toHaveBeenCalledWith('SENT')
  vi.mocked(sendTestMail).mockRejectedValue(new ApiError('沒有權限'))
  testButton().click()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('沒有權限')
})

it('save emits saved', async () => {
  const wrapper = await open()
  await typeMail('x@y.z')
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
  expect(saveMonitorSetting).toHaveBeenCalledWith('x@y.z', 'true')
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('save failure keeps dialog open', async () => {
  vi.mocked(saveMonitorSetting).mockRejectedValue(new ApiError('壞了'))
  const wrapper = await open()
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('壞了')
  expect(wrapper.emitted('saved')).toBeUndefined()
})

it('test mail network error shows generic error, not no-permission', async () => {
  await open()
  vi.mocked(sendTestMail).mockRejectedValue(new TypeError('Failed to fetch'))
  testButton().click()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('發生錯誤')
  expect(message.error).not.toHaveBeenCalledWith('loginStr.notPermission')
})
