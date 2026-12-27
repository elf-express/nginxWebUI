/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { post } from '../http'
import { notifyError } from '../notify'
import CodePane from './CodePane.vue'
import PreviewModal from './PreviewModal.vue'

vi.mock('../http', async importOriginal => ({ ...await importOriginal<typeof import('../http')>(), post: vi.fn() }))
vi.mock('../notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => vi.clearAllMocks())

const content = () => document.querySelector<HTMLElement>('.ant-modal .code-text')!

it('posts id and type and shows readonly text', async () => {
  vi.mocked(post).mockResolvedValue('upstream a {\n  server 1;\n}')
  const wrapper = mount(PreviewModal, { props: { open: true, type: 'upstream', id: '9' } })
  await flushPromises()
  expect(post).toHaveBeenCalledWith('/adminPage/main/preview', { id: '9', type: 'upstream' })
  expect(content().textContent).toBe('upstream a {\n  server 1;\n}')
  // 唯讀：對話框裡沒有可以輸入的東西
  expect(document.querySelector('.ant-modal :is(input, textarea, [contenteditable])')).toBeNull()
  expect(content().getAttribute('aria-label')).toBe('commonStr.preview')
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
  expect(content().textContent).toBe('stream {}')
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
  expect(content().textContent).toBe('http {}')
  await wrapper.setProps({ text: '' })
  expect(content().textContent).toBe('')
  expect(post).not.toHaveBeenCalled()
})

it('preview is 960 by 760 with line numbers', async () => {
  const wrapper = mount(PreviewModal, { props: { open: true, text: 'http {\n  a;\n}' } })
  await flushPromises()
  const modal = wrapper.getComponent(Modal)
  // centered 讓 antd 把預設的 top 100px 與 padding-bottom 24px 歸零，高度上限才等於視窗減 24px
  expect(modal.props()).toMatchObject({ width: 960, centered: true, wrapClassName: 'preview-modal' })
  expect(document.querySelector('.ant-modal-wrap')!.classList).toContain('preview-modal')
  expect(wrapper.getComponent(CodePane).props()).toEqual({ text: 'http {\n  a;\n}', ariaLabel: 'commonStr.preview' })
  expect(document.querySelector('.ant-modal-body .code-lines')!.textContent).toBe('1\n2\n3')
})

// jsdom 不排版，寫在 <style> 的數值改讀元件原始檔比對
const source = readFileSync(resolve(process.cwd(), 'src/shared/components/PreviewModal.vue'), 'utf8')
const cssRule = (selector: string) => source.split(`\n${selector} {`)[1]?.split('}')[0] ?? ''

it('stays inside the window with fixed header and footer', () => {
  expect(cssRule('.ant-modal-wrap.preview-modal .ant-modal')).toContain('max-width: calc(100vw - 24px);')
  const box = cssRule('.preview-modal .ant-modal-content')
  for (const rule of ['display: flex;', 'flex-direction: column;', 'box-sizing: border-box;', 'height: 760px;', 'max-height: calc(100vh - 24px);']) {
    expect(box).toContain(rule)
  }
  const body = cssRule('.preview-modal .ant-modal-body')
  for (const rule of ['flex: 1;', 'min-height: 0;', 'display: flex;', 'flex-direction: column;']) expect(body).toContain(rule)
  // 捲動只在 CodePane 裡，對話框自己不捲
  expect(source).not.toMatch(/overflow(-[xy])?: (auto|scroll)/)
})

it('subtitle is separate from the title and only shown when given', async () => {
  const wrapper = mount(PreviewModal, { props: { open: true, text: '', subtitle: 'a.example.com' } })
  await flushPromises()
  expect(document.querySelector('.preview-subtitle')!.textContent).toBe('a.example.com')
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('commonStr.preview')
  await wrapper.setProps({ subtitle: undefined })
  expect(document.querySelector('.preview-subtitle')).toBeNull()
})
