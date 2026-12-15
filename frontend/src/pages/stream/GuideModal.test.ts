import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { saveGuide } from './api'
import GuideModal from './GuideModal.vue'

vi.mock('./api', () => ({ saveGuide: vi.fn() }))
enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn() as never)
  vi.mocked(saveGuide).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const okButton = () => $<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const confirmOptions = () => vi.mocked(Modal.confirm).mock.calls[0][0]

async function open() {
  const wrapper = mount(GuideModal, { props: { open: true } })
  await flushPromises()
  return wrapper
}
async function check() {
  $<HTMLInputElement>('#logStatus')!.click()
  await flushPromises()
}
async function submit() {
  okButton().click()
  await flushPromises()
}

it('checked asks confirm with guideConfirm', async () => {
  await open()
  expect($('.ant-modal-title')?.textContent).toBe('httpStr.guide')
  expect($<HTMLInputElement>('#logStatus')!.checked).toBe(false)
  await check()
  await submit()
  expect(Modal.confirm).toHaveBeenCalledTimes(1)
  expect(confirmOptions().content).toBe('stream.guideConfirm')
  expect(saveGuide).not.toHaveBeenCalled()
})

it('cancel sends nothing', async () => {
  const wrapper = await open()
  await check()
  await submit()
  // 使用者按取消：onOk 不會被呼叫
  expect(saveGuide).not.toHaveBeenCalled()
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect(okButton().classList.contains('ant-btn-loading')).toBe(false)
})

it('confirm sends true then saved and close', async () => {
  const wrapper = await open()
  await check()
  await submit()
  await confirmOptions().onOk!()
  await flushPromises()
  expect(saveGuide).toHaveBeenCalledWith(true)
  expect(wrapper.emitted('saved')).toHaveLength(1)
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('double submit sends once', async () => {
  let release!: () => void
  vi.mocked(saveGuide).mockReturnValue(new Promise<void>(resolve => { release = resolve }))
  const wrapper = await open()
  await check()
  await submit()
  const ok = confirmOptions().onOk!()
  await flushPromises()
  await submit()
  expect(Modal.confirm).toHaveBeenCalledTimes(1)
  expect(saveGuide).toHaveBeenCalledTimes(1)
  release()
  await ok
  await flushPromises()
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('unchecked submits without confirm', async () => {
  const wrapper = await open()
  await submit()
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect(saveGuide).toHaveBeenCalledTimes(1)
  expect(saveGuide).toHaveBeenCalledWith(false)
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('unchecked double submit sends once', async () => {
  let release!: () => void
  vi.mocked(saveGuide).mockReturnValue(new Promise<void>(resolve => { release = resolve }))
  await open()
  await submit()
  await submit()
  expect(saveGuide).toHaveBeenCalledTimes(1)
  release()
  await flushPromises()
})

it('failure resets submitting', async () => {
  vi.mocked(saveGuide).mockRejectedValue(new ApiError('boom'))
  const wrapper = await open()
  await check()
  await submit()
  await confirmOptions().onOk!()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('boom')
  expect(okButton().classList.contains('ant-btn-loading')).toBe(false)
  expect(wrapper.emitted('saved')).toBeUndefined()
  // 可再送
  vi.mocked(saveGuide).mockResolvedValue()
  await submit()
  expect(Modal.confirm).toHaveBeenCalledTimes(2)
})

it('unchecked failure notifies and resets submitting', async () => {
  vi.mocked(saveGuide).mockRejectedValue(new ApiError('boom'))
  const wrapper = await open()
  await submit()
  expect(message.error).toHaveBeenCalledWith('boom')
  expect(okButton().classList.contains('ant-btn-loading')).toBe(false)
  expect(wrapper.emitted('saved')).toBeUndefined()
  await submit()
  expect(saveGuide).toHaveBeenCalledTimes(2)
})
