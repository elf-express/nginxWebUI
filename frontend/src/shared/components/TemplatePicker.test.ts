import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../i18n'
import { fetchGroupI18n, fetchTemplates } from '../templates'
import TemplatePicker from './TemplatePicker.vue'

vi.mock('../templates', async importOriginal => ({
  ...await importOriginal<typeof import('../templates')>(),
  fetchTemplates: vi.fn(),
  fetchGroupI18n: vi.fn(),
}))
enableAutoUnmount(afterEach)

const templates = [
  { id: '1', name: 'limit_req', groupName: 'rateLimit' },
  { id: '2', name: 'mine', groupName: null },
  { id: '3', name: 'limit_conn', groupName: 'rateLimit' },
]

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({
    'templateGroup.rateLimit': '限流與連線數',
    'templateGroup.custom': '自訂模板',
    'commonStr.ok': '確定',
    'commonStr.close': '關閉',
  })
  vi.mocked(fetchTemplates).mockResolvedValue(templates)
  vi.mocked(fetchGroupI18n).mockResolvedValue({ rateLimit: 'templateGroup.rateLimit' })
})

async function open() {
  const wrapper = mount(TemplatePicker, { props: { open: true }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
const search = () => document.querySelector<HTMLInputElement>('.ant-modal input')!
const footerButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button'))
// ant 會在兩個中文字的按鈕文字中間插空白（全站一致），比對時去掉空白
const label = (el: Element) => el.textContent!.replace(/\s/g, '')
const button = (text: string) => footerButtons().find(b => label(b) === text)!

function key(el: Element, k: string) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
}

it('shows translated group names', async () => {
  await open()
  const text = document.querySelector('[role="listbox"]')!.textContent!
  expect(text).toContain('限流與連線數')
  expect(text).toContain('自訂模板')
  expect(text).not.toContain('rateLimit')
  // 依第一次出現的組排序，組內保持原順序
  expect(options().map(o => o.textContent!.trim())).toEqual(['limit_req', 'limit_conn', 'mine'])
  expect(options().every(o => o.getAttribute('aria-selected') === 'false')).toBe(true)
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('templatePickerStr.title')
})

it('focuses search on open', async () => {
  await open()
  await new Promise(r => setTimeout(r, 0))
  expect(document.activeElement).toBe(search())
  expect(search().getAttribute('aria-label')).toBe('templatePickerStr.search')
  expect(search().getAttribute('placeholder')).toBe('templatePickerStr.search')
})

it('filters and shows empty text', async () => {
  await open()
  search().value = 'CONN'
  search().dispatchEvent(new Event('input'))
  await flushPromises()
  expect(options().map(o => o.textContent!.trim())).toEqual(['limit_conn'])
  search().value = '(.*'
  search().dispatchEvent(new Event('input'))
  await flushPromises()
  expect(options()).toHaveLength(0)
  expect(document.querySelector('.ant-modal-body')!.textContent).toContain('templatePickerStr.empty')
})

it('shows loading text while fetching', async () => {
  let resolve!: (v: typeof templates) => void
  vi.mocked(fetchTemplates).mockReturnValue(new Promise(r => { resolve = r }))
  mount(TemplatePicker, { props: { open: true } })
  await flushPromises()
  expect(document.querySelector('.ant-modal-body')!.textContent).toContain('templatePickerStr.loading')
  resolve(templates)
  await flushPromises()
  expect(document.querySelector('.ant-modal-body')!.textContent).not.toContain('templatePickerStr.loading')
})

it('keyboard selects with arrows and enter', async () => {
  const wrapper = await open()
  key(search(), 'Tab')
  await flushPromises()
  expect(document.activeElement).toBe(options()[0])
  expect(options()[0].tabIndex).toBe(0)
  key(document.activeElement!, 'ArrowDown')
  await flushPromises()
  key(document.activeElement!, 'ArrowDown')
  await flushPromises()
  expect(options()[1].getAttribute('aria-selected')).toBe('true')
  expect(options()[1].tabIndex).toBe(0)
  expect(options()[0].tabIndex).toBe(-1)
  expect(document.activeElement).toBe(options()[1])
  key(document.activeElement!, 'Enter')
  await flushPromises()
  expect(wrapper.emitted('select')).toEqual([[templates[2]]])
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('arrows stop at the ends', async () => {
  await open()
  options()[0].focus()
  key(options()[0], 'ArrowUp')
  await flushPromises()
  expect(options()[0].getAttribute('aria-selected')).toBe('true')
  for (let i = 0; i < 5; i++) {
    key(document.activeElement!, 'ArrowDown')
    await flushPromises()
  }
  expect(options()[2].getAttribute('aria-selected')).toBe('true')
  key(document.activeElement!, 'ArrowUp')
  await flushPromises()
  expect(options()[1].getAttribute('aria-selected')).toBe('true')
})

it('escape closes without select', async () => {
  const wrapper = await open()
  options()[0].click()
  await flushPromises()
  key(options()[0], 'Escape')
  await flushPromises()
  expect(wrapper.emitted('select')).toBeUndefined()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('double click selects', async () => {
  const wrapper = await open()
  options()[2].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await flushPromises()
  expect(wrapper.emitted('select')).toEqual([[templates[1]]])
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('footer shows close and ok', async () => {
  const wrapper = await open()
  expect(footerButtons().map(label)).toEqual(['關閉', '確定'])
  expect(button('確定').disabled).toBe(true)
  options()[0].click()
  await flushPromises()
  expect(button('確定').disabled).toBe(false)
  button('確定').click()
  await flushPromises()
  expect(wrapper.emitted('select')).toEqual([[templates[0]]])
  expect(wrapper.emitted('close')).toHaveLength(1)
  button('關閉').click()
  expect(wrapper.emitted('close')).toHaveLength(2)
  expect(wrapper.emitted('select')).toHaveLength(1)
})

it('load failure shows alert and reload, no prompt', async () => {
  const prompt = vi.spyOn(window, 'prompt').mockImplementation(() => null)
  vi.mocked(fetchTemplates).mockRejectedValueOnce(new Error('x'))
  vi.mocked(fetchGroupI18n).mockResolvedValue({})
  await open()
  const alert = document.querySelector('.ant-alert-error')!
  expect(alert).not.toBeNull()
  expect(alert.textContent).toContain('templatePickerStr.loadFailed')
  expect(prompt).not.toHaveBeenCalled()
  Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal-body button')).find(b => b.textContent!.trim() === 'spaStr.reload')!.click()
  await flushPromises()
  expect(fetchTemplates).toHaveBeenCalledTimes(2)
  expect(document.querySelector('.ant-alert-error')).toBeNull()
  expect(options()).toHaveLength(3)
})

it('refetches on every open', async () => {
  const wrapper = await open()
  options()[0].click()
  await flushPromises()
  await wrapper.setProps({ open: false })
  await flushPromises()
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(fetchTemplates).toHaveBeenCalledTimes(2)
  expect(fetchGroupI18n).toHaveBeenCalledTimes(2)
  expect(options().every(o => o.getAttribute('aria-selected') === 'false')).toBe(true)
})

it('english texts', async () => {
  setMessages({
    'templatePickerStr.title': 'Select parameter template',
    'templatePickerStr.search': 'Search by template name or group…',
    'templateGroup.rateLimit': 'Rate limiting',
    'templateGroup.custom': 'Custom Templates',
    'commonStr.ok': '&nbsp;&nbsp;OK&nbsp;&nbsp;',
    'commonStr.close': 'Close',
  })
  await open()
  const cjk = /[一-鿿]/
  const title = document.querySelector('.ant-modal-title')!.textContent!
  expect(title).toBe('Select parameter template')
  expect(search().placeholder).toBe('Search by template name or group…')
  const labels = footerButtons().map(label)
  expect(labels).toEqual(['Close', 'OK'])
  for (const text of [title, search().placeholder, ...labels, document.querySelector('[role="listbox"]')!.textContent!]) {
    expect(text).not.toMatch(cjk)
    expect(text).not.toContain('&nbsp;')
  }
})
