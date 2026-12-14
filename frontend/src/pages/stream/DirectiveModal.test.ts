import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { saveDirective, type StreamRow } from './api'
import DirectiveModal from './DirectiveModal.vue'

vi.mock('./api', () => ({ saveDirective: vi.fn() }))
enableAutoUnmount(afterEach)

const legacyRow: StreamRow = { id: 's1', name: 'proxy_timeout', value: '10s', configMode: 'legacy', rawContent: null }

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.mocked(saveDirective).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const title = () => $('.ant-modal-title')?.textContent
const nameInput = () => $<HTMLInputElement>('#name')!
const valueInput = () => $<HTMLTextAreaElement>('#value')!

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flushPromises()
}

async function submit() {
  $<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
}

it('blank name warns noname', async () => {
  const wrapper = mount(DirectiveModal, { props: { open: true } })
  await flushPromises()
  expect(valueInput().tagName).toBe('TEXTAREA')
  await typeInto(nameInput(), '   ')
  await typeInto(valueInput(), 'line1\nline2')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('stream.noname')
  expect(saveDirective).not.toHaveBeenCalled()
  expect(wrapper.emitted('saved')).toBeUndefined()

  // 值不檢查：空值也送出
  await typeInto(nameInput(), 'proxy_timeout')
  await typeInto(valueInput(), '')
  await submit()
  expect(saveDirective).toHaveBeenCalledWith({ id: '', name: 'proxy_timeout', value: '' })
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('titles for add and edit', async () => {
  const wrapper = mount(DirectiveModal, { props: { open: true } })
  await flushPromises()
  expect(title()).toBe('stream.add')
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true, row: legacyRow })
  await flushPromises()
  expect(title()).toBe('stream.edit')
  expect(nameInput().value).toBe('proxy_timeout')
  expect(valueInput().value).toBe('10s')
  await typeInto(valueInput(), '20s')
  await submit()
  expect(saveDirective).toHaveBeenCalledWith({ id: 's1', name: 'proxy_timeout', value: '20s' })
})

it('resets between opens', async () => {
  const wrapper = mount(DirectiveModal, { props: { open: true } })
  await flushPromises()
  await typeInto(nameInput(), 'draft')
  await typeInto(valueInput(), 'draft value')
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(nameInput().value).toBe('')
  expect(valueInput().value).toBe('')

  await wrapper.setProps({ open: false })
  // 缺鍵（後端省略 null）也當空字串
  await wrapper.setProps({ open: true, row: { id: 's2', name: 'n', configMode: 'legacy' } as StreamRow })
  await flushPromises()
  expect(nameInput().value).toBe('n')
  expect(valueInput().value).toBe('')
})

it('backend error is shown and stays open', async () => {
  vi.mocked(saveDirective).mockRejectedValue(new ApiError('blockEditorStr.legacyOverwriteBlocked'))
  const wrapper = mount(DirectiveModal, { props: { open: true, row: legacyRow } })
  await flushPromises()
  await submit()
  expect(message.error).toHaveBeenCalledWith('blockEditorStr.legacyOverwriteBlocked')
  expect(wrapper.emitted('saved')).toBeUndefined()
})
