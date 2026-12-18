import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import CodeEditor from './CodeEditor.vue'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

function stubCodeMirror() {
  let value = ''
  let change = () => {}
  const wrapper = document.createElement('div')
  const editor = {
    getValue: () => value,
    setValue: vi.fn((text: string) => {
      value = text
      change()
    }),
    on: (_event: 'change', callback: () => void) => { change = callback },
    refresh: vi.fn(),
    toTextArea: vi.fn(),
    getWrapperElement: () => wrapper,
  }
  const fromTextArea = vi.fn((element: HTMLTextAreaElement, _options: object) => {
    value = element.value
    return editor
  })
  vi.stubGlobal('CodeMirror', { fromTextArea })
  return { editor, fromTextArea, wrapper }
}

it('creates with legacy options', () => {
  const { editor, fromTextArea, wrapper } = stubCodeMirror()
  const text = '</textarea><img src=x>'
  const component = mount(CodeEditor, { props: { modelValue: text } })

  expect(fromTextArea).toHaveBeenCalledWith(component.get('textarea').element, {
    mode: 'nginx',
    theme: 'monokai',
    lineNumbers: true,
    lineWrapping: false,
    tabSize: 4,
    indentUnit: 4,
    matchBrackets: true,
    readOnly: false,
  })
  expect(editor.getValue()).toBe(text)
  expect(component.find('img').exists()).toBe(false)
  expect(wrapper.style.border).toBe('1px solid rgb(68, 68, 68)')
  expect(wrapper.style.backgroundColor).toBe('')
})

it('readonly creates readOnly', () => {
  const { fromTextArea, wrapper } = stubCodeMirror()
  mount(CodeEditor, { props: { modelValue: 'events {}', readonly: true, ariaLabel: 'Target' } })

  expect(fromTextArea).toHaveBeenCalledWith(expect.any(HTMLTextAreaElement), expect.objectContaining({
    readOnly: true,
    screenReaderLabel: 'Target',
  }))
  expect(wrapper.style.backgroundColor).toBe('rgb(48, 48, 48)')
})

it('v-model updates editor', async () => {
  const { editor } = stubCodeMirror()
  const component = mount(CodeEditor, { props: { modelValue: 'old' } })

  await component.setProps({ modelValue: 'new' })
  expect(editor.setValue).toHaveBeenCalledWith('new')
  expect(component.emitted('update:modelValue')).toBeUndefined()

  editor.setValue('already in editor')
  editor.setValue.mockClear()
  await component.setProps({ modelValue: 'already in editor' })
  expect(editor.setValue).not.toHaveBeenCalled()
})

it('editor change emits update', () => {
  const { editor } = stubCodeMirror()
  const component = mount(CodeEditor, { props: { modelValue: 'old' } })

  editor.setValue('new')
  expect(component.emitted('update:modelValue')).toEqual([['new']])
})

it('refresh when becoming visible', async () => {
  const { editor } = stubCodeMirror()
  const component = mount(CodeEditor, { props: { modelValue: 'events {}', visible: false } })
  expect(editor.refresh).not.toHaveBeenCalled()

  await component.setProps({ visible: true })
  await nextTick()
  expect(editor.refresh).toHaveBeenCalledOnce()

  await component.setProps({ modelValue: 'http {}', visible: true })
  expect(editor.refresh).toHaveBeenCalledOnce()
})

it('missing CodeMirror shows errorInfo', async () => {
  const component = mount(CodeEditor, { props: { modelValue: 'events {}' } })
  await nextTick()
  expect(component.get('.code-editor-error').text()).toBe('commonStr.errorInfo')
})

it('border color prop', async () => {
  const { wrapper } = stubCodeMirror()
  const component = mount(CodeEditor, { props: { modelValue: '', borderColor: 'orange', borderWidth: '2px' } })
  expect(wrapper.style.border).toBe('2px solid orange')

  await component.setProps({ borderColor: 'gray', borderWidth: '1px' })
  expect(wrapper.style.border).toBe('1px solid gray')
})

it('unmount restores textarea', () => {
  const { editor } = stubCodeMirror()
  const component = mount(CodeEditor, { props: { modelValue: '' } })
  component.unmount()

  expect(editor.toTextArea).toHaveBeenCalledOnce()
})
