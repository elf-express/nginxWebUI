import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import CodeEditor from '../../shared/components/CodeEditor.vue'
import SubFileList from './SubFileList.vue'

const files = [{ name: 'a', conf: 'first' }, { name: 'b', conf: '</textarea><img src=x onerror=window.__x=1>' }]
function mountList(readonly = true) {
  return mount(SubFileList, { props: { files, readonly }, global: { stubs: { CodeEditor: true } } })
}
it('titles listed collapsed by default', () => {
  const w = mountList()
  expect(w.findAll('.sub-file').map(f => f.attributes('data-sub-name'))).toEqual(['a', 'b'])
  expect(w.findAll('.sub-title').map(b => [b.text(), b.attributes('aria-expanded')])).toEqual([['a ▼', 'false'], ['b ▼', 'false']])
})
it('click or enter toggles only that file', async () => {
  const [a, b] = mountList().findAll('button')
  await b.trigger('click')
  expect(b.attributes('aria-expanded')).toBe('true')
  expect(a.attributes('aria-expanded')).toBe('false')
  await b.trigger('keydown.enter')
  expect(b.attributes('aria-expanded')).toBe('false')
})
it.each([false, true])('editable edit emits new files array (readonly=%s)', readonly => {
  const w = mountList(readonly)
  w.findAllComponents(CodeEditor)[1].vm.$emit('update:modelValue', 'updated')
  if (readonly) expect(w.emitted('update:files')).toBeUndefined()
  else expect(w.emitted('update:files')?.[0]).toEqual([[files[0], { ...files[1], conf: 'updated' }]])
  expect(files[1].conf).toContain('</textarea>')
})
it('expand passes visible and literal content', async () => {
  const w = mountList()
  const editor = w.findAllComponents(CodeEditor)[1]
  expect(editor.props('visible')).toBe(false)
  await w.findAll('button')[1].trigger('click')
  expect(editor.props('visible')).toBe(true)
  expect(editor.props('modelValue')).toBe(files[1].conf)
  expect(w.find('img').exists()).toBe(false)
})
