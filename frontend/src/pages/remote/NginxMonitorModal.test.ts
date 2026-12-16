import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction } from '../../shared/confirm'
import { post } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { sendTestMail } from '../../shared/mail'
import { notifyError } from '../../shared/notify'
import MailSettingModal from '../../shared/components/MailSettingModal.vue'
import { saveNginxStatus } from './opsApi'
import NginxMonitorModal from './NginxMonitorModal.vue'

vi.mock('./opsApi', async original => ({ ...await original<typeof import('./opsApi')>(), saveNginxStatus: vi.fn() }))
vi.mock('../../shared/http', () => ({ post: vi.fn() }))
vi.mock('../../shared/mail', async original => ({ ...await original<typeof import('../../shared/mail')>(), sendTestMail: vi.fn() }))
vi.mock('../../shared/confirm', () => ({ confirmAction: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn() as never)
  vi.spyOn(message, 'success').mockImplementation(vi.fn() as never)
  setMessages({ 'commonStr.ok': '確定', 'commonStr.close': '關閉', 'commonStr.open': '開啟' })
  vi.mocked(post).mockResolvedValue({ mail: 'a@b.c', nginxMonitor: 'true' })
})
const label = (el: Element) => el.textContent!.replace(/\s/g, '')
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal button')].find(el => label(el) === text)!
const mail = () => document.querySelector<HTMLInputElement>('#monitor-mail')!
async function type(value: string) {
  mail().value = value
  mail().dispatchEvent(new Event('input'))
  await flushPromises()
}
async function open() {
  const w = mount(NginxMonitorModal, { props: { open: false }, global: { stubs: { MailSettingModal: true } } })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}
it('load failure notifies and closes without dialog', async () => {
  vi.mocked(post).mockRejectedValue('failed')
  const w = await open()
  expect(notifyError).toHaveBeenCalledWith('failed')
  expect(w.emitted('close')).toHaveLength(1)
  expect(document.querySelector('.ant-modal')).toBeNull()
})
it.each(['false', '', null, 'TRUE'])('missing setting shows closed (%s)', async nginxMonitor => {
  vi.mocked(post).mockResolvedValue({ mail: null, nginxMonitor })
  await open()
  expect(mail().value).toBe('')
  expect(document.querySelector('#monitor-switch')!.closest('.ant-select')!.textContent).toContain('關閉')
})
it('invalid mail blocked only when monitor on', async () => {
  await open()
  await type('abc')
  button('確定').click()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.emailTips')
  expect(saveNginxStatus).not.toHaveBeenCalled()
})
it('blank mail with monitor off saves empty', async () => {
  vi.mocked(post).mockResolvedValue({ mail: 'a@b.c', nginxMonitor: 'false' })
  const w = await open()
  await type('   ')
  button('確定').click()
  await flushPromises()
  expect(saveNginxStatus).toHaveBeenCalledWith('', false)
  expect(w.emitted('close')).toHaveLength(1)
})
it('footer shows ok and close', async () => {
  await open()
  expect([...document.querySelectorAll('.ant-modal-footer button')].map(label)).toEqual(['確定', '關閉'])
})
it('test mail confirms then validates', async () => {
  await open()
  await type('abc')
  button('remoteStr.testMail').click()
  expect(confirmAction).toHaveBeenCalledWith('remoteStr.testSend', expect.any(Function))
  expect(message.warning).not.toHaveBeenCalled()
  await vi.mocked(confirmAction).mock.calls[0][1]()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.emailTips')
  expect(sendTestMail).not.toHaveBeenCalled()
  await type('a@b.c')
  button('remoteStr.testMail').click()
  await vi.mocked(confirmAction).mock.calls[1][1]()
  expect(sendTestMail).toHaveBeenCalledOnce()
  expect(sendTestMail).toHaveBeenCalledWith('a@b.c')
  expect(message.success).toHaveBeenCalledWith('remoteStr.sendSuccess')
})
it('set smtp opens mail setting modal', async () => {
  const w = await open()
  button('remoteStr.setSmtp').click()
  await flushPromises()
  expect(w.getComponent(MailSettingModal).props('open')).toBe(true)
})
it('double ok saves once', async () => {
  await open()
  await type('  a@b.c ')
  button('確定').click()
  button('確定').click()
  expect(saveNginxStatus).toHaveBeenCalledOnce()
  expect(saveNginxStatus).toHaveBeenCalledWith('a@b.c', true)
})
it('save failure keeps dialog open', async () => {
  vi.mocked(saveNginxStatus).mockRejectedValue('failed')
  const w = await open()
  button('確定').click()
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith('failed')
  expect(w.emitted('close')).toBeUndefined()
  expect(mail().value).toBe('a@b.c')
})
