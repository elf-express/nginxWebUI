/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import CodeEditor from '../../shared/components/CodeEditor.vue'
import TargetPanel from './TargetPanel.vue'
import SubFileList from './SubFileList.vue'

const ext = { conf: 'main', fileList: [{ name: 'a', conf: 'sub' }] }
function mountPanel(decompose = false) {
  return mount(TargetPanel, { props: { ext, path: '/etc/nginx/nginx.conf', decompose }, global: { stubs: { CodeEditor: true, SubFileList: true } } })
}
it('target panel has its own heading', () => {
  const w = mountPanel()
  expect(w.get('section.target-main').attributes('aria-labelledby')).toBe('conf-target-title')
  expect(w.get('h2#conf-target-title').text()).toBe('confStr.target：/etc/nginx/nginx.conf')
  expect(w.find('.target-main h2').exists()).toBe(false)
  expect(w.getComponent(CodeEditor).props()).toMatchObject({ readonly: true, modelValue: 'main', ariaLabel: 'confStr.target' })
})
it('sub files only when decompose', async () => {
  const w = mountPanel()
  expect(w.find('.target-subs').exists()).toBe(false)
  await w.setProps({ decompose: true })
  expect(w.getComponent(SubFileList).props()).toMatchObject({ readonly: true, files: ext.fileList })
  await w.setProps({ ext: { conf: '', fileList: [] } })
  expect(w.find('.target-subs').exists()).toBe(false)
})
it('has no write action', () => {
  const w = mount(TargetPanel, { props: { ext, path: '/etc/nginx/nginx.conf', decompose: true }, global: { stubs: { CodeEditor: true } } })
  expect(w.findAllComponents(CodeEditor).map(editor => editor.props('readonly'))).toEqual([true, true])
  expect(w.find('[data-action]').exists()).toBe(false)
})
it('main editors are 420px and sub editors keep 300px', () => {
  const w = mount(TargetPanel, { props: { ext, path: '/etc/nginx/nginx.conf', decompose: true }, global: { stubs: { CodeEditor: true } } })
  expect(w.findAllComponents(CodeEditor).map(editor => editor.classes('main-editor'))).toEqual([true, false])
  expect(w.find('.main-editor .sub-file').exists()).toBe(false)
  const page = readFileSync(resolve(process.cwd(), 'src/pages/conf/ConfPage.vue'), 'utf8')
  expect(page).toMatch(/:deep\(\.main-editor \.CodeMirror\) \{[^}]*\bheight: 420px; min-height: 360px;/)
})

enableAutoUnmount(afterEach)
afterEach(() => { document.body.innerHTML = '' })

const shown = () => [...document.querySelectorAll<HTMLElement>('.ant-tooltip')]
  .filter(el => el.style.display !== 'none').map(el => el.textContent)

// jsdom 沒有版面也沒有 ResizeObserver：指定尺寸後用視窗 resize 讓它重量
async function showHeading(value: string, scroll: number) {
  mount(TargetPanel, { props: { ext, path: value, decompose: false }, attachTo: document.body,
    global: { stubs: { CodeEditor: true, SubFileList: true } } })
  const heading = document.querySelector<HTMLElement>('h2#conf-target-title')!
  Object.defineProperty(heading, 'scrollWidth', { configurable: true, value: scroll })
  Object.defineProperty(heading, 'clientWidth', { configurable: true, value: 200 })
  window.dispatchEvent(new Event('resize'))
  await flushPromises()
  return heading
}

it('heading has no tabindex when it fits', async () => {
  const heading = await showHeading('/etc/nginx', 200)
  expect(heading.textContent).toBe('confStr.target：/etc/nginx')
  expect(heading.hasAttribute('tabindex')).toBe(false)
  expect(heading.id).toBe('conf-target-title')
  expect(document.querySelector('section.target-main')!.getAttribute('aria-labelledby')).toBe('conf-target-title')
})

it('truncated heading is focusable and shows the whole heading', async () => {
  const heading = await showHeading('/etc/<b>x</b>/nginx', 300)
  expect(heading.getAttribute('tabindex')).toBe('0')
  expect(heading.textContent).toBe('confStr.target：/etc/<b>x</b>/nginx')
  expect(heading.id).toBe('conf-target-title')
  expect(document.querySelector('section.target-main')!.getAttribute('aria-labelledby')).toBe('conf-target-title')

  heading.focus()
  await vi.waitFor(() => expect(shown()).toEqual(['confStr.target：/etc/<b>x</b>/nginx']))
  expect(document.querySelector('.ant-tooltip b')).toBeNull()
})
