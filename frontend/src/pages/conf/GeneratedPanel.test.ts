/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import GeneratedPanel from './GeneratedPanel.vue'
import CodeEditor from '../../shared/components/CodeEditor.vue'
import SubFileList from './SubFileList.vue'

function show(editMode = false, decompose = true) {
  return mount(GeneratedPanel, { props: { tmp: '/tmp/conf', main: 'main', subs: [{ name: 'a', conf: 'sub' }], editMode, decompose },
    global: { stubs: { CodeEditor: true, SubFileList: true } } })
}
it('title has build and tmp', () => { expect(show().text()).toContain('confStr.build：/tmp/conf') })
it('editor editable', () => { expect(show().getComponent(CodeEditor).props('readonly')).toBe(false) })
it('orange border in edit mode', () => {
  expect(show(true).getComponent(CodeEditor).props()).toMatchObject({ borderColor: '#FF5722', borderWidth: '2px' })
  expect(show().getComponent(CodeEditor).props()).toMatchObject({ borderColor: '#444', borderWidth: '1px' })
})
it('sub files only when decompose', async () => {
  const w = show(false, false)
  expect(w.findComponent(SubFileList).exists()).toBe(false)
  await w.setProps({ decompose: true })
  expect(w.getComponent(SubFileList).props('readonly')).toBe(false)
  await w.setProps({ subs: [] })
  expect(w.findComponent(SubFileList).exists()).toBe(false)
})
it('sub edit emits update', () => {
  const w = show()
  const edited = [{ name: 'a', conf: 'new' }]
  w.getComponent(SubFileList).vm.$emit('update:files', edited)
  expect(w.emitted('update:subs')).toEqual([[edited]])
})
it('has no write action', () => {
  const w = mount(GeneratedPanel, { props: { tmp: '/tmp/conf', main: 'main', subs: [{ name: 'a', conf: 'sub' }], editMode: false, decompose: true },
    global: { stubs: { CodeEditor: true } } })
  expect(w.findAllComponents(CodeEditor)).toHaveLength(2)
  expect(w.find('[data-action]').exists()).toBe(false)
})
it('main editors are 420px and sub editors keep 300px', () => {
  const w = mount(GeneratedPanel, { props: { tmp: '/tmp/conf', main: 'main', subs: [{ name: 'a', conf: 'sub' }], editMode: false, decompose: true },
    global: { stubs: { CodeEditor: true } } })
  const editors = w.findAllComponents(CodeEditor)
  expect(editors.map(editor => editor.classes('main-editor'))).toEqual([true, false])
  expect(editors[0].classes('generated-main')).toBe(true)
  expect(w.find('.main-editor .sub-file').exists()).toBe(false)
  const page = readFileSync(resolve(process.cwd(), 'src/pages/conf/ConfPage.vue'), 'utf8')
  expect(page).toMatch(/:deep\(\.main-editor \.CodeMirror\) \{[^}]*\bheight: 420px; min-height: 360px;/)
})
