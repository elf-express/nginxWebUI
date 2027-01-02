import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Select } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { sendTestMail, SMTP_CARD_URL } from '../../shared/mail'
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
    'commonStr.success': 'SAVED', 'mailStr.recipient': '收件人', 'mailStr.goToCard': 'GOTOCARD',
    'mailStr.noRecipientHint': 'NORECIPIENT', 'mailStr.monitorOffHint': 'MONITOROFF', 'mailStr.upstreamHint': 'WILLSEND',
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
const footer = () => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')]
const [closeButton, testButton, submitButton] = [0, 1, 2].map(index => () => footer()[index])
async function submit() {
  submitButton().click()
  await flushPromises()
}
const hints = () => [...document.querySelectorAll('.ant-modal [role="status"]')]
const links = () => [...document.querySelectorAll<HTMLAnchorElement>('.ant-modal-body a')]
const wrap = () => document.querySelector<HTMLElement>('.ant-modal-wrap')!
const CLOSERS: [string, () => void][] = [
  ['the X', () => document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()],
  ['Esc', () => wrap().dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }))],
  ['the mask', () => wrap().click()],
  ['the close button', () => closeButton().click()],
]

it('footer shows close, test and submit', async () => {
  await open()
  expect(footer().map(label)).toEqual(['關閉', 'TESTMAIL', '提交'])
  expect(submitButton().classList).toContain('ant-btn-primary')
})

it('shows the recipients read-only and has no SMTP button', async () => {
  await open()
  expect(mail().value).toBe('a@b.c')
  expect(mail().readOnly).toBe(true)
  expect(document.querySelector('label[for="monitor-mail"]')!.textContent).toBe('收件人')
  expect(document.querySelectorAll('.ant-modal-body button, .ant-modal-body a')).toHaveLength(0)
})

it.each([null, '', ' '])('without recipients shows one hint and one link (%j)', async value => {
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: value, upstreamMonitor: 'false' })
  await open()
  expect(hints().map(label)).toEqual(['NORECIPIENT'])
  expect(hints()[0].classList).toContain('ant-alert-warning')
  expect(links().map(label)).toEqual(['GOTOCARD'])
  expect(links()[0].getAttribute('href')).toBe(SMTP_CARD_URL)
  expect(document.querySelector('.ant-modal')!.textContent!.split('NORECIPIENT')).toHaveLength(2)
})

it('hint follows the monitor switch', async () => {
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: 'a@b.c', upstreamMonitor: 'false' })
  const wrapper = await open()
  expect(hints().map(label)).toEqual(['MONITOROFF'])
  wrapper.getComponent(Select).vm.$emit('update:value', 'true')
  await flushPromises()
  expect(hints().map(label)).toEqual(['WILLSEND'])
  expect(hints()[0].classList).toContain('ant-alert-info')
  expect(links()).toHaveLength(0)
})

it('load failure notifies and closes', async () => {
  vi.mocked(fetchMonitorSetting).mockRejectedValue(new ApiError('無接口權限'))
  const wrapper = await open()
  expect(message.error).toHaveBeenCalledWith('無接口權限')
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(document.querySelector('.ant-modal')).toBeNull()
})

it('ignores a read that finishes after closing and reopening', async () => {
  let finish!: (setting: { mail: string; upstreamMonitor: string }) => void
  vi.mocked(fetchMonitorSetting).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const wrapper = await open()
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  finish({ mail: 'old@b.c', upstreamMonitor: 'false' })
  await flushPromises()
  expect(mail().value).toBe('a@b.c')
  expect(hints().map(label)).toEqual(['WILLSEND'])
})

it.each(['nobody', ''])('test mail without at sign warns and sends nothing (%j)', async value => {
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: value, upstreamMonitor: 'false' })
  await open()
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

it('saves with the recipients read just before saving', async () => {
  const wrapper = await open()
  expect(mail().value).toBe('a@b.c')
  // 監控開關以視窗上選的為準，只有收件人用重讀的
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: 'x@y.z', upstreamMonitor: 'false' })
  await submit()
  expect(saveMonitorSetting).toHaveBeenCalledExactlyOnceWith('x@y.z', 'true')
  expect(message.success).toHaveBeenCalledWith('SAVED')
  expect(wrapper.emitted('saved')).toHaveLength(1)
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('does not save when the recipients cannot be read again', async () => {
  const wrapper = await open()
  vi.mocked(fetchMonitorSetting).mockRejectedValue(new ApiError('讀不到'))
  await submit()
  expect(message.error).toHaveBeenCalledWith('讀不到')
  expect(saveMonitorSetting).not.toHaveBeenCalled()
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
  expect(submitButton().classList).not.toContain('ant-btn-loading')
})

it('save failure keeps dialog open', async () => {
  vi.mocked(saveMonitorSetting).mockRejectedValue(new ApiError('壞了'))
  const wrapper = await open()
  await submit()
  expect(message.error).toHaveBeenCalledWith('壞了')
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
})

it('turning the monitor on without recipients shows the server message and stays open', async () => {
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: null, upstreamMonitor: 'false' })
  vi.mocked(saveMonitorSetting).mockRejectedValue(new ApiError('信箱格式不對'))
  const wrapper = await open()
  wrapper.getComponent(Select).vm.$emit('update:value', 'true')
  await submit()
  expect(saveMonitorSetting).toHaveBeenCalledWith('', 'true')
  expect(message.error).toHaveBeenCalledWith('信箱格式不對')
  expect(wrapper.emitted('close')).toBeUndefined()
})

it.each(CLOSERS)('closes with %s', async (_name, press) => {
  const wrapper = await open()
  press()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it.each(CLOSERS)('cannot be closed with %s while saving', async (_name, press) => {
  let finish!: () => void
  vi.mocked(saveMonitorSetting).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const wrapper = await open()
  await submit()
  expect(submitButton().classList).toContain('ant-btn-loading')
  expect(closeButton().disabled).toBe(true)
  expect(testButton().disabled).toBe(true)
  press()
  expect(wrapper.emitted('close')).toBeUndefined()
  finish()
  await flushPromises()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('marks the fields and the submit button busy only while saving', async () => {
  let finish!: () => void
  vi.mocked(saveMonitorSetting).mockReturnValue(new Promise(resolve => { finish = resolve }))
  await open()
  const busy = () => [...document.querySelectorAll('.ant-modal [aria-busy="true"]')]
  expect(busy()).toEqual([])
  await submit()
  expect(busy()).toHaveLength(2)
  expect(busy()[0].contains(mail())).toBe(true)
  expect(busy()[0].contains(document.getElementById('monitor-switch'))).toBe(true)
  expect(busy()[1]).toBe(submitButton())
  finish()
  await flushPromises()
  expect(busy()).toEqual([])
})

it('locks the monitor select only while saving', async () => {
  let fail!: (error: Error) => void
  vi.mocked(saveMonitorSetting).mockReturnValue(new Promise((_, reject) => { fail = reject }))
  const wrapper = await open()
  const select = () => wrapper.getComponent(Select).element as HTMLElement
  expect(select().classList).not.toContain('ant-select-disabled')
  await submit()
  expect(select().classList).toContain('ant-select-disabled')
  expect((document.getElementById('monitor-switch') as HTMLInputElement).disabled).toBe(true)
  fail(new ApiError('壞了'))
  await flushPromises()
  expect(select().classList).not.toContain('ant-select-disabled')
})

it('the link cannot leave the page while saving', async () => {
  let fail!: (error: Error) => void
  vi.mocked(fetchMonitorSetting).mockResolvedValue({ mail: '', upstreamMonitor: 'false' })
  vi.mocked(saveMonitorSetting).mockReturnValue(new Promise((_, reject) => { fail = reject }))
  await open()
  const blocked = () => {
    // jsdom 不會換頁；先記下元件有沒有擋，再自己擋掉
    let prevented = false
    document.addEventListener('click', e => {
      prevented = e.defaultPrevented
      e.preventDefault()
    }, { once: true })
    links()[0].click()
    return prevented
  }
  expect(blocked()).toBe(false)
  await submit()
  expect(blocked()).toBe(true)
  fail(new ApiError('壞了'))
  await flushPromises()
  expect(blocked()).toBe(false)
})

it.each([0, 400])('returns the focus to the button that opened it (%i ms after opening)', async wait => {
  const trigger = document.body.appendChild(document.createElement('button'))
  trigger.focus()
  // 焦點在視窗真的收起後才還回去，這裡要跑完整的動畫流程
  const wrapper = mount(MonitorModal, { props: { open: true }, attachTo: document.body, global: { stubs: { transition: false } } })
  await flushPromises()
  await new Promise(resolve => setTimeout(resolve, wait))
  closeButton().focus()
  await wrapper.setProps({ open: false })
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
})

it.each<[string, (trigger: HTMLButtonElement) => void]>([
  ['disabled', trigger => { trigger.disabled = true }],
  ['gone', trigger => trigger.remove()],
])('leaves the focus alone when the button that opened it is %s', async (_, change) => {
  const trigger = document.body.appendChild(document.createElement('button'))
  trigger.focus()
  const wrapper = mount(MonitorModal, { props: { open: true }, attachTo: document.body, global: { stubs: { transition: false } } })
  await flushPromises()
  change(trigger)
  const focus = vi.spyOn(trigger, 'focus')
  await wrapper.setProps({ open: false })
  await vi.waitFor(() => expect(wrap().style.display).toBe('none'))
  await flushPromises()
  expect(focus).not.toHaveBeenCalled()
})

it('test mail network error shows generic error, not no-permission', async () => {
  await open()
  vi.mocked(sendTestMail).mockRejectedValue(new TypeError('Failed to fetch'))
  testButton().click()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('發生錯誤')
  expect(message.error).not.toHaveBeenCalledWith('loginStr.notPermission')
})
