/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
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
