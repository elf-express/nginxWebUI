import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { post } from '../http'
import { notifyError } from '../notify'
import PreviewModal from './PreviewModal.vue'

vi.mock('../http', async importOriginal => ({ ...await importOriginal<typeof import('../http')>(), post: vi.fn() }))
vi.mock('../notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => vi.clearAllMocks())

const area = () => document.querySelector<HTMLTextAreaElement>('.ant-modal textarea')!

it('posts id and type and shows readonly text', async () => {
  vi.mocked(post).mockResolvedValue('upstream a {\n  server 1;\n}')
  const wrapper = mount(PreviewModal, { props: { open: true, type: 'upstream', id: '9' } })
  await flushPromises()
  expect(post).toHaveBeenCalledWith('/adminPage/main/preview', { id: '9', type: 'upstream' })
  expect(area().value).toBe('upstream a {\n  server 1;\n}')
  expect(area().readOnly).toBe(true)
  expect(area().getAttribute('aria-label')).toBe('commonStr.preview')
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('commonStr.preview')
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button'))
  expect(buttons.map(b => b.textContent!.trim())).toEqual(['commonStr.close'])
  buttons[0].click()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('omits id for whole-block preview', async () => {
  vi.mocked(post).mockResolvedValue('stream {}')
  const wrapper = mount(PreviewModal, { props: { open: false, type: 'stream' } })
  await flushPromises()
  expect(post).not.toHaveBeenCalled()
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(post).toHaveBeenCalledWith('/adminPage/main/preview', { type: 'stream' })
  expect(area().value).toBe('stream {}')
})

it('failure notifies and closes', async () => {
  const err = new Error('x')
  vi.mocked(post).mockRejectedValue(err)
  const wrapper = mount(PreviewModal, { props: { open: true, type: 'http' } })
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(err)
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('text prop shows text without request', async () => {
  const wrapper = mount(PreviewModal, { props: { open: true, text: 'http {}' } })
  await flushPromises()
  expect(area().value).toBe('http {}')
  await wrapper.setProps({ text: '' })
  expect(area().value).toBe('')
  expect(post).not.toHaveBeenCalled()
})
