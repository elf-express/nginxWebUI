import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../http'
import { setMessages } from '../i18n'
import { fetchMailSetting, saveMailSetting } from '../mail'
import MailSettingModal from './MailSettingModal.vue'

vi.mock('../mail', async importOriginal => ({
  ...await importOriginal<typeof import('../mail')>(), fetchMailSetting: vi.fn(), saveMailSetting: vi.fn(),
}))
enableAutoUnmount(afterEach)

const setting = {
  mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_passSet: true,
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(message, 'error').mockImplementation(vi.fn() as never)
  vi.spyOn(message, 'warning').mockImplementation(vi.fn() as never)
  setMessages({
    'commonStr.ok': '確定', 'commonStr.close': '關閉', 'commonStr.submit': '提交', 'commonStr.errorInfo': '發生錯誤',
    'mailStr.passSet': 'SET', 'mailStr.passUnset': 'UNSET', 'mailStr.noFill': 'NOFILL', 'remoteStr.setSmtp': '設置SMTP',
  })
  vi.mocked(fetchMailSetting).mockResolvedValue(setting)
})
afterEach(() => vi.restoreAllMocks())

async function open() {
  const wrapper = mount(MailSettingModal, { props: { open: true } })
  await flushPromises()
  return wrapper
}
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const type = async (id: string, value: string) => {
  input(id).value = value
  input(id).dispatchEvent(new Event('input'))
  await flushPromises()
}
const primary = () => document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const label = (el: Element) => el.textContent!.replace(/\s/g, '')

it('load failure shows backend message and closes', async () => {
  vi.mocked(fetchMailSetting).mockRejectedValue(new ApiError('無接口權限'))
  const wrapper = await open()
  expect(message.error).toHaveBeenCalledWith('無接口權限')
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(document.querySelector('.ant-modal')).toBeNull()
  expect(document.getElementById('mail_host')).toBeNull()
})

it('password empty and shows set state', async () => {
  await open()
  expect(input('mail_host').value).toBe('smtp.local')
  expect(input('mail_pass').value).toBe('')
  expect(input('mail_pass').getAttribute('autocomplete')).toBe('new-password')
  expect(document.querySelector('.ant-modal')!.textContent).toContain('SET')
  expect(document.querySelector('.ant-modal')!.textContent).not.toContain('UNSET')
})

it('shows unset state and null ssl falls back to first option', async () => {
  vi.mocked(fetchMailSetting).mockResolvedValue({ ...setting, mail_passSet: false, mail_ssl: undefined as unknown as string })
  await open()
  expect(document.querySelector('.ant-modal')!.textContent).toContain('UNSET')
  expect(document.querySelector('.ant-select-selection-item')!.getAttribute('title')).toBe('commonStr.open')
})

it('blank host warns noFill', async () => {
  await open()
  await type('mail_host', '  ')
  primary().click()
  await flushPromises()
  expect(message.warning).toHaveBeenCalledWith('NOFILL')
  expect(saveMailSetting).not.toHaveBeenCalled()
})

it('empty password sends blank when already set', async () => {
  vi.mocked(saveMailSetting).mockResolvedValue(undefined)
  await open()
  primary().click()
  await flushPromises()
  expect(saveMailSetting).toHaveBeenCalledWith({
    mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_pass: '',
  })
})

it('save failure keeps dialog open', async () => {
  vi.mocked(saveMailSetting).mockRejectedValue(new ApiError('boom'))
  const wrapper = await open()
  primary().click()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('boom')
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
  expect(document.querySelector('.ant-modal')).not.toBeNull()
})

it('save success emits saved and close', async () => {
  vi.mocked(saveMailSetting).mockResolvedValue(undefined)
  const wrapper = await open()
  await type('mail_pass', 'newpass')
  primary().click()
  await flushPromises()
  expect(vi.mocked(saveMailSetting).mock.calls[0][0].mail_pass).toBe('newpass')
  expect(wrapper.emitted('saved')).toHaveLength(1)
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('footer shows ok and close', async () => {
  await open()
  expect(label(primary())).toBe('確定')
  expect(label(primary())).not.toBe('提交')
  expect(Array.from(document.querySelectorAll('.ant-modal-footer button')).map(label)).toEqual(['確定', '關閉'])
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('設置SMTP')
})

it('close while saving is ignored and late success emits close once', async () => {
  let resolve!: () => void
  vi.mocked(saveMailSetting).mockReturnValue(new Promise<void>(r => { resolve = r }))
  const wrapper = await open()
  primary().click()
  await flushPromises()
  const closeBtn = document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')[1]
  closeBtn.click()
  document.querySelector<HTMLButtonElement>('.ant-modal-close')?.click()
  await flushPromises()
  expect(wrapper.emitted('close')).toBeUndefined()
  resolve()
  await flushPromises()
  expect(wrapper.emitted('saved')).toHaveLength(1)
  expect(wrapper.emitted('close')).toHaveLength(1)
})
