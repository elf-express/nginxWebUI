/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseBlock, previewBlock, saveBlock } from '../block/api'
import { setMessages } from '../i18n'
import BlockEditorModal, { type BlockEditorOptions } from './BlockEditorModal.vue'

vi.mock('../block/api', () => ({ parseBlock: vi.fn(), previewBlock: vi.fn(), saveBlock: vi.fn() }))
vi.mock('ant-design-vue', async importOriginal => {
  const actual = await importOriginal<typeof import('ant-design-vue')>()
  return { ...actual, Modal: Object.assign(actual.Modal, { confirm: vi.fn() }) }
})
enableAutoUnmount(afterEach)
beforeEach(() => vi.clearAllMocks())

const upstream: BlockEditorOptions = { kind: 'upstream', header: 'upstream a', body: '\n  server 1;\n', context: 'http-upstream' }
const stream: BlockEditorOptions = { kind: 'stream', header: 'map $a $b', body: '\n  1 2;\n', context: 'stream-child' }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const fire = async (id: string) => { $(id).click(); await flushPromises() }
const mountIt = async (options: BlockEditorOptions, open = true) => {
  const wrapper = mount(BlockEditorModal, { props: { open, options } })
  await flushPromises()
  return wrapper
}
const typeBody = async (value: string) => {
  const el = $<HTMLTextAreaElement>('blockBody')
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flushPromises()
}
const confirmDialog = () => vi.mocked(Modal.confirm).mock.calls[0][0]
const deferred = <T>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

it('upstream offers HTTP and TCP/UDP and can switch', async () => {
  const wrapper = await mountIt(upstream)
  const select = wrapper.findComponent({ name: 'ASelect' })
  expect(select.props('options')).toEqual([{ value: 'http-upstream', label: 'HTTP' }, { value: 'stream-upstream', label: 'TCP/UDP' }])
  expect(select.props('disabled')).toBe(false)
  select.vm.$emit('update:value', 'stream-upstream')
  await flushPromises()
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await fire('blockSave')
  expect(vi.mocked(saveBlock).mock.calls[0][1]).toMatchObject({ proxyType: 1 })
  expect($('blockPrefix').textContent).toBe('upstream')
  expect($<HTMLInputElement>('blockHeader').value).toBe('a')
})

it('stream context is disabled', async () => {
  const wrapper = await mountIt(stream)
  const select = wrapper.findComponent({ name: 'ASelect' })
  expect(select.props('disabled')).toBe(true)
  expect(select.props('options')).toEqual([{ value: 'stream-child', label: 'Stream' }])
  expect(document.getElementById('blockPrefix')).toBeNull()
})

it('title conflict asks confirm', async () => {
  await mountIt({ ...upstream, header: 'upstream a' })
  vi.mocked(parseBlock).mockResolvedValue({ success: true, status: '200', obj: { header: 'upstream b', body: '\n  server 2;\n' } })
  await typeBody('\n  server 1;\n')
  await fire('blockParse')
  expect(parseBlock).toHaveBeenCalledWith('upstream', '\n  server 1;\n', 'http-upstream')
  expect(confirmDialog().content).toBe('blockEditorStr.titleConflict')
  expect($<HTMLInputElement>('blockHeader').value).toBe('a')
  await confirmDialog().onOk!()
  await flushPromises()
  expect($<HTMLInputElement>('blockHeader').value).toBe('b')
  expect($<HTMLTextAreaElement>('blockBody').value).toBe('\n  server 2;\n')
})

it('same or empty title applies without asking', async () => {
  await mountIt({ ...upstream, header: '' })
  vi.mocked(parseBlock).mockResolvedValue({ success: true, status: '200', obj: { header: 'upstream z', body: 'x' } })
  await fire('blockParse')
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect($<HTMLInputElement>('blockHeader').value).toBe('z')
})

it('parse sends original body when unchanged and drops reply when draft changed', async () => {
  await mountIt({ ...upstream, body: 'a\r\nb' })
  const d = deferred<never>()
  vi.mocked(parseBlock).mockReturnValue(d.promise)
  await fire('blockParse')
  expect(parseBlock).toHaveBeenCalledWith('upstream', 'a\r\nb', 'http-upstream')
  await typeBody('changed')
  d.resolve({ success: true, status: '200', obj: { header: 'upstream q', body: 'zzz' } } as never)
  await flushPromises()
  expect($<HTMLTextAreaElement>('blockBody').value).toBe('changed')
  expect($<HTMLInputElement>('blockHeader').value).toBe('a')
})

it('title conflict reply is ignored when draft changed during confirm', async () => {
  await mountIt(upstream)
  vi.mocked(parseBlock).mockResolvedValue({ success: true, status: '200', obj: { header: 'upstream b', body: 'x' } })
  await fire('blockParse')
  await typeBody('edited meanwhile')
  await confirmDialog().onOk!()
  expect($<HTMLInputElement>('blockHeader').value).toBe('a')
})

it('title conflict confirm after close does nothing', async () => {
  const wrapper = await mountIt(upstream)
  vi.mocked(parseBlock).mockResolvedValue({ success: true, status: '200', obj: { header: 'upstream b', body: 'x' } })
  await fire('blockParse')
  await wrapper.setProps({ open: false })
  await confirmDialog().onOk!()
  expect($<HTMLInputElement>('blockHeader').value).toBe('a')
})

it('parse failure shows message', async () => {
  await mountIt(upstream)
  vi.mocked(parseBlock).mockResolvedValue({ success: false, status: '200', msg: 'bad block' })
  await fire('blockParse')
  expect($('blockError').textContent).toBe('bad block')
})

it('failure without msg or with network error shows default text', async () => {
  await mountIt(upstream)
  vi.mocked(parseBlock).mockResolvedValueOnce({ success: false, status: '200' })
  await fire('blockParse')
  expect($('blockError').textContent).toBe('commonStr.errorInfo')
  vi.mocked(parseBlock).mockRejectedValueOnce(new Error('net'))
  await fire('blockParse')
  expect($('blockError').textContent).toBe('commonStr.errorInfo')
})

it('session expiry leaves no error text', async () => {
  const { SessionExpiredError } = await import('../http')
  await mountIt(upstream)
  vi.mocked(parseBlock).mockRejectedValueOnce(new SessionExpiredError('x'))
  await fire('blockParse')
  expect($('blockError').textContent).toBe('')
})

it('preview renders literally', async () => {
  const wrapper = await mountIt({ ...upstream, body: '\n  <img src=x onerror=alert(1)>;\n' })
  await fire('blockPreview')
  expect($('blockOutput').textContent).toBe('upstream a {\n  <img src=x onerror=alert(1)>;\n}')
  expect($('blockOutput').style.display).not.toBe('none')
  expect(document.querySelector('.ant-modal img')).toBeNull()
  expect(wrapper.find('img').exists()).toBe(false)
  await fire('blockPreview')
  expect($('blockOutput').style.display).toBe('none')
  await fire('blockPreview')
  await typeBody('x')
  expect($('blockOutput').style.display).toBe('none')
})

it('stream preview calls previewBlock', async () => {
  await mountIt({ ...stream, id: '7' })
  vi.mocked(previewBlock).mockResolvedValue({ success: true, status: '200', obj: 'map $a $b {\n  1 2;\n}' })
  await fire('blockPreview')
  expect(previewBlock).toHaveBeenCalledWith('7', 'map $a $b', '\n  1 2;\n')
  expect($('blockOutput').textContent).toBe('map $a $b {\n  1 2;\n}')
  expect($('blockOutput').style.display).not.toBe('none')
})

it('stream preview sends empty id for new block', async () => {
  await mountIt(stream)
  vi.mocked(previewBlock).mockResolvedValue({ success: true, status: '200', obj: 'x' })
  await fire('blockPreview')
  expect(vi.mocked(previewBlock).mock.calls[0][0]).toBe('')
})

it('save error moves caret to line', async () => {
  await mountIt({ ...upstream, body: 'ab\ncd\nef' })
  vi.mocked(saveBlock).mockResolvedValue({ success: false, status: '200', msg: 'E', obj: { line: 3, column: 1 } as never })
  await fire('blockSave')
  expect($('blockError').textContent).toBe('E')
  const area = $<HTMLTextAreaElement>('blockBody')
  // E-582：後端回報的是 body 座標，第 3 行第 1 欄就是 'ab\ncd\n' 之後，固定值不經 offsetOf
  expect(area.selectionStart).toBe(6)
  expect(area.selectionEnd).toBe(6)
  expect(document.activeElement).toBe(area)
})

it('save error on first body line moves caret to that column', async () => {
  // E-582：後端對 body「server 1.1.1.1:80 }」回報 1:19（不含合成的「upstream a {」），游標停在 }
  await mountIt({ ...upstream, body: 'server 1.1.1.1:80 }' })
  vi.mocked(saveBlock).mockResolvedValue({ success: false, status: '200', msg: 'E', obj: { line: 1, column: 19 } as never })
  await fire('blockSave')
  const area = $<HTMLTextAreaElement>('blockBody')
  expect(area.selectionStart).toBe(18)
  expect(area.value.charAt(area.selectionStart)).toBe('}')
})

it('save error without line leaves caret alone, and edited draft skips caret', async () => {
  await mountIt({ ...upstream, body: 'ab\ncd\nef' })
  vi.mocked(saveBlock).mockResolvedValueOnce({ success: false, status: '200', msg: 'E' })
  await fire('blockSave')
  expect(document.activeElement).not.toBe($('blockBody'))
  const d = deferred<never>()
  vi.mocked(saveBlock).mockReturnValueOnce(d.promise)
  await fire('blockSave')
  await typeBody('zz')
  d.resolve({ success: false, status: '200', msg: 'E2', obj: { line: 1, column: 1 } } as never)
  await flushPromises()
  expect($('blockError').textContent).toBe('E2')
  expect(document.activeElement).not.toBe($('blockBody'))
})

it('save success emits saved then close', async () => {
  const wrapper = await mountIt(upstream)
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: { id: 1 } })
  await fire('blockSave')
  expect(wrapper.emitted('saved')).toEqual([[{ id: 1 }]])
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(Object.keys(wrapper.emitted())).toEqual(expect.arrayContaining(['saved', 'close']))
})

it('stale response after close is ignored', async () => {
  const wrapper = await mountIt(upstream)
  const d = deferred<never>()
  vi.mocked(saveBlock).mockReturnValue(d.promise)
  await fire('blockSave')
  await wrapper.setProps({ open: false })
  d.resolve({ success: false, status: '200', msg: 'late' } as never)
  await flushPromises()
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect($('blockError').textContent).toBe('')
})

it('stale success and network failure after close are ignored', async () => {
  const wrapper = await mountIt(upstream)
  const d = deferred<never>()
  vi.mocked(saveBlock).mockReturnValueOnce(d.promise)
  await fire('blockSave')
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  d.resolve({ success: true, status: '200', obj: 1 } as never)
  await flushPromises()
  expect(wrapper.emitted('saved')).toBeUndefined()
  const p = deferred<never>()
  vi.mocked(parseBlock).mockReturnValueOnce(p.promise)
  await fire('blockParse')
  await wrapper.setProps({ open: false })
  p.resolve(undefined as never)
  await flushPromises()
  expect($('blockError').textContent).toBe('')
})

it('network failure after close is ignored', async () => {
  const wrapper = await mountIt(upstream)
  let reject!: (e: Error) => void
  vi.mocked(parseBlock).mockReturnValue(new Promise((_, r) => { reject = r }))
  await fire('blockParse')
  await wrapper.setProps({ open: false })
  reject(new Error('net'))
  await flushPromises()
  expect($('blockError').textContent).toBe('')
})

it('double click save sends once', async () => {
  await mountIt(upstream)
  const d = deferred<never>()
  vi.mocked(saveBlock).mockReturnValue(d.promise)
  $('blockSave').click()
  $('blockSave').click()
  await flushPromises()
  expect(saveBlock).toHaveBeenCalledTimes(1)
  expect($('blockSave').classList.contains('ant-btn-loading')).toBe(true)
  d.resolve({ success: true, status: '200', obj: 1 } as never)
  await flushPromises()
  expect($('blockSave').classList.contains('ant-btn-loading')).toBe(false)
})

it('convertLegacy confirms before save', async () => {
  await mountIt({ ...upstream, convertLegacy: true })
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await fire('blockSave')
  expect(confirmDialog().content).toBe('blockEditorStr.confirmConvert')
  expect(saveBlock).not.toHaveBeenCalled()
  await confirmDialog().onOk!()
  expect(saveBlock).toHaveBeenCalledOnce()
  expect(vi.mocked(saveBlock).mock.calls[0][1]).toMatchObject({ convertLegacy: 'true' })
})

it('save is ignored while a save is already in flight', async () => {
  await mountIt({ ...upstream, convertLegacy: true })
  const d = deferred<never>()
  vi.mocked(saveBlock).mockReturnValue(d.promise)
  await fire('blockSave')
  const onOk = confirmDialog().onOk!()
  await flushPromises()
  await fire('blockSave')
  expect(Modal.confirm).toHaveBeenCalledTimes(1)
  d.resolve({ success: true, status: '200', obj: 1 } as never)
  await onOk
})

it('upstream save payload', async () => {
  await mountIt({ ...upstream, id: '5' })
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await fire('blockSave')
  expect(saveBlock).toHaveBeenCalledWith('upstream', {
    id: '5', name: 'a', proxyType: 0, rawContent: '\n  server 1;\n', convertLegacy: 'false',
  })
})

it('new upstream block saves with empty id', async () => {
  await mountIt({ ...upstream, header: 'upstream b' })
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await fire('blockSave')
  expect(vi.mocked(saveBlock).mock.calls[0][1]).toMatchObject({ id: '', name: 'b', convertLegacy: 'false' })
})

it('stream save payload has no convertLegacy', async () => {
  await mountIt({ ...stream, id: '3' })
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await fire('blockSave')
  expect(saveBlock).toHaveBeenCalledWith('stream', { id: '3', header: 'map $a $b', rawContent: '\n  1 2;\n' })
})

it('help texts by kind', async () => {
  const a = await mountIt(upstream)
  expect($('blockMonitorNote')).not.toBeNull()
  expect(document.getElementById('blockStreamHelp')).toBeNull()
  expect(document.getElementById('blockSnapshot')).toBeNull()
  expect($('blockHelp').textContent).toBe('blockEditorStr.pasteHelp')
  a.unmount()
  const b = await mountIt({ ...stream, convertLegacy: true })
  expect($('blockStreamHelp')).not.toBeNull()
  expect(document.getElementById('blockMonitorNote')).toBeNull()
  expect($('blockSnapshot')).not.toBeNull()
  b.unmount()
})

it('shows line numbers and syncs gutter scroll', async () => {
  await mountIt({ ...upstream, body: 'a\nb\nc' })
  expect($('blockLines').textContent).toBe('1\n2\n3')
  expect($('blockLines').getAttribute('aria-hidden')).toBe('true')
  const area = $<HTMLTextAreaElement>('blockBody')
  expect(area.getAttribute('wrap')).toBe('off')
  area.scrollTop = 5
  area.dispatchEvent(new Event('scroll'))
  expect($('blockLines').scrollTop).toBe(5)
  await typeBody('a\nb')
  expect($('blockLines').textContent).toBe('1\n2')
})

it('reopening resets the draft and footer buttons close', async () => {
  const wrapper = await mountIt(upstream)
  await typeBody('dirty')
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  expect($<HTMLTextAreaElement>('blockBody').value).toBe('\n  server 1;\n')
  await fire('blockClose')
  expect(wrapper.emitted('close')).toHaveLength(1)
  ;(document.querySelector('.ant-modal-close') as HTMLElement).click()
  await flushPromises()
  expect(wrapper.emitted('close')).toHaveLength(2)
})

it('opens closed then fills draft on open, with default header/body', async () => {
  const wrapper = await mountIt({ kind: 'upstream', context: 'http-upstream' }, false)
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect($<HTMLInputElement>('blockHeader').value).toBe('')
  expect($<HTMLTextAreaElement>('blockBody').value).toBe('')
})

it('changing options while open resets the draft and drops stale responses', async () => {
  const wrapper = await mountIt(upstream)
  const d = deferred<never>()
  vi.mocked(saveBlock).mockReturnValue(d.promise)
  await fire('blockSave')
  await wrapper.setProps({ options: { ...stream, id: '9' } })
  await flushPromises()
  expect($<HTMLInputElement>('blockHeader').value).toBe('map $a $b')
  expect($<HTMLTextAreaElement>('blockBody').value).toBe('\n  1 2;\n')
  d.resolve({ success: true, status: '200', obj: 1 } as never)
  await flushPromises()
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
})

it('convert confirmation accepted after close does not save', async () => {
  const wrapper = await mountIt({ ...upstream, convertLegacy: true })
  await fire('blockSave')
  const onOk = confirmDialog().onOk!
  await wrapper.setProps({ open: false })
  await onOk()
  expect(saveBlock).not.toHaveBeenCalled()
})

const http: BlockEditorOptions = { kind: 'http', id: '8', context: 'http-map', header: 'map $a $b', body: 'a b;\nc d;' }

afterEach(() => setMessages({}))

it('http context label is translated and locked', async () => {
  setMessages({ 'blockEditorStr.contextHttpMap': 'HTTP Map' })
  const wrapper = await mountIt(http)
  const select = wrapper.findComponent({ name: 'ASelect' })
  expect(select.props('options')).toEqual([{ value: 'http-map', label: 'HTTP Map' }])
  expect(select.props('disabled')).toBe(true)
  expect($('blockContext').closest('.ant-select')?.textContent).toContain('HTTP Map')
})

it('http header has no prefix', async () => {
  await mountIt({ ...http, header: 'map ' })
  expect($('blockPrefix')).toBeNull()
  expect($<HTMLInputElement>('blockHeader').value).toBe('map ')
})

it('http shows map help', async () => {
  setMessages({ 'httpMapStr.help': 'Map help' })
  await mountIt(http)
  expect($('blockHttpMapHelp').textContent).toBe('Map help')
  expect($('blockStreamHelp')).toBeNull()
  expect($('blockMonitorNote')).toBeNull()
})

it('http preview renders locally', async () => {
  await mountIt(http)
  await fire('blockPreview')
  expect(previewBlock).not.toHaveBeenCalled()
  expect($('blockOutput').textContent).toBe('map $a $b {a b;\nc d;\n}')
  expect($('blockOutput').style.display).not.toBe('none')
  await fire('blockPreview')
  expect($('blockOutput').style.display).toBe('none')
})

it('stream preview still calls backend', async () => {
  vi.mocked(previewBlock).mockResolvedValue({ success: true, status: '200', obj: 'remote' })
  await mountIt(stream)
  await fire('blockPreview')
  expect(previewBlock).toHaveBeenCalledWith('', stream.header, stream.body)
  expect($('blockOutput').textContent).toBe('remote')
})

it('upstream submit fields unchanged', async () => {
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await mountIt({ ...upstream, id: '9' })
  await fire('blockSave')
  expect(saveBlock).toHaveBeenCalledWith('upstream', {
    id: '9', name: 'a', proxyType: 0, rawContent: upstream.body, convertLegacy: 'false',
  })
})

it('http submit sends id header rawContent only', async () => {
  vi.mocked(saveBlock).mockResolvedValue({ success: true, status: '200', obj: 1 })
  await mountIt(http)
  await fire('blockSave')
  expect(vi.mocked(saveBlock).mock.calls).toStrictEqual([['http', { id: '8', header: http.header, rawContent: http.body }]])
})

it('http legacy convert confirms and shows snapshot', async () => {
  await mountIt({ ...http, convertLegacy: true })
  expect($('blockSnapshot').textContent).toContain('blockEditorStr.snapshot')
  await fire('blockSave')
  expect(confirmDialog().content).toBe('blockEditorStr.confirmConvert')
  confirmDialog().onCancel?.()
  expect(saveBlock).not.toHaveBeenCalled()
})

it('http error moves caret to line', async () => {
  vi.mocked(saveBlock).mockResolvedValue({ success: false, status: '200', msg: 'm', obj: { line: 2, column: 1 } as never })
  await mountIt(http)
  await fire('blockSave')
  const area = $<HTMLTextAreaElement>('blockBody')
  expect($('blockError').textContent).toBe('m')
  expect(area.selectionStart).toBe(5)
  expect(area.value).toBe(http.body)
})

// jsdom 不排版，寫在 <style> 的數值改讀元件原始檔比對
const source = readFileSync(resolve(process.cwd(), 'src/shared/components/BlockEditorModal.vue'), 'utf8')
const cssRule = (selector: string, css = source) => css.split(`${selector} {`)[1]?.split('}')[0] ?? ''

it.each([['upstream', upstream], ['stream', stream], ['http', http]])(
  'first row has context and header side by side (%s)', async (kind, options) => {
    await mountIt(options)
    const row = document.querySelector('.block-row')!
    expect(row.children).toHaveLength(2)
    const [contextField, headerField] = row.children
    expect(contextField.firstElementChild!.matches('label[for="blockContext"]')).toBe(true)
    expect(contextField.querySelector('#blockContext')).not.toBeNull()
    expect(headerField.firstElementChild!.matches('label[for="blockHeader"]')).toBe(true)
    expect(headerField.querySelector('#blockHeader')).not.toBeNull()
    expect(headerField.querySelector('#blockPrefix') !== null).toBe(kind === 'upstream')
    // 不加必填星號
    expect(document.querySelector('.ant-form-item-required')).toBeNull()
    expect(row.textContent).not.toContain('*')
  },
)

it('first row is 170px plus the rest and stacks on narrow screens', () => {
  expect(cssRule('.block-row')).toContain('display: grid')
  expect(cssRule('.block-row')).toContain('grid-template-columns: 170px 1fr;')
  // 欄位可以縮到比內容窄，才不會撐破對話框
  expect(cssRule('.block-field')).toContain('min-width: 0')
  expect(cssRule('.block-row', source.split('@media (max-width: 560px)')[1])).toContain('grid-template-columns: 1fr;')
})

it.each([['upstream', upstream], ['stream', stream], ['http', http]])(
  'braces sit inside the body frame (%s)', async (_kind, options) => {
    await mountIt(options)
    const frame = document.querySelector('.block-frame')!
    expect(frame.children).toHaveLength(3)
    const [open, editor, close] = frame.children
    expect(open.matches('div.block-brace')).toBe(true)
    expect(open.textContent).toBe('{')
    expect([...editor.children].map(el => el.id)).toEqual(['blockLines', 'blockBody'])
    expect(close.matches('div.block-brace')).toBe(true)
    expect(close.textContent).toBe('}')
    expect(document.querySelectorAll('.block-brace')).toHaveLength(2)
    // 唯讀：外框裡只有內文可以輸入
    expect([...frame.querySelectorAll('input, textarea, [contenteditable]')].map(el => el.id)).toEqual(['blockBody'])
  },
)

it('body keeps 32vh and the frame shows keyboard focus', () => {
  expect(cssRule('#blockLines')).toContain('height: 32vh')
  expect(cssRule('.block-body')).toContain('height: 32vh')
  expect(cssRule('.block-frame:focus-within')).toMatch(/border-color: .+box-shadow: 0 0 0 2px /)
})

it('help, error, output and footer keep their order', async () => {
  const wrapper = await mountIt({ ...upstream, convertLegacy: true })
  expect(wrapper.findComponent(Modal).props('width')).toBe('min(1100px, 92vw)')
  const after = [...document.querySelectorAll('.block-frame ~ *')].map(el => el.id)
  expect(after).toEqual(['blockHelp', 'blockSnapshot', 'blockMonitorNote', 'blockError', 'blockOutput'])
  expect($('blockError').getAttribute('role')).toBe('alert')
  const footer = [...document.querySelectorAll('.ant-modal-footer button')].map(el => el.id)
  expect(footer).toEqual(['blockParse', 'blockPreview', 'blockSave', 'blockClose'])
})

// 對話框離場動畫結束才還焦點；VTU 預設把 Transition 換成 stub，不會觸發，這組改用真的
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })
const mountAnimated = async (open: boolean) => {
  const wrapper = mount(BlockEditorModal, { props: { open, options: upstream }, global: { stubs: { transition: false } } })
  await flushPromises()
  return wrapper
}
const editorWrap = () => $('blockHeader').closest<HTMLElement>('.ant-modal-wrap')!
const entered = () => until(() => expect(editorWrap().querySelector('.ant-modal')!.className).not.toContain('zoom-enter'))
const left = () => until(() => expect(editorWrap().style.display).toBe('none'))
const addButton = (id: string, parent: HTMLElement = document.body) => {
  const el = parent.appendChild(document.createElement('button'))
  el.id = id
  el.focus()
  return el
}
const outside: HTMLElement[] = []
const track = <T extends HTMLElement>(el: T) => { outside.push(el); return el }
afterEach(() => outside.splice(0).forEach(el => el.remove()))
// 動畫跑完才卸載：Vue 卸載時不會取消已排的進場計時器，jsdom 拆掉後才觸發會丟 document is not defined。
// afterEach 後註冊的先跑，所以會在 enableAutoUnmount 卸載之前等完
const settled = () => {
  const dialog = document.querySelector<HTMLElement>('.ant-modal')
  return !dialog || dialog.closest<HTMLElement>('.ant-modal-wrap')!.style.display === 'none' || !dialog.className.includes('ant-zoom-')
}
afterEach(() => until(() => expect(settled()).toBe(true)))

it('focuses the title on every open', async () => {
  const wrapper = await mountIt(upstream)
  expect(document.activeElement?.id).toBe('blockHeader')
  await wrapper.setProps({ open: false })
  $('blockHeader').blur()
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(document.activeElement?.id).toBe('blockHeader')
})

it('changing options while open leaves focus where the user put it', async () => {
  const wrapper = await mountIt(upstream)
  $('blockBody').focus()
  await wrapper.setProps({ options: { ...upstream, header: 'upstream z' } })
  await flushPromises()
  expect($<HTMLInputElement>('blockHeader').value).toBe('z')
  expect(document.activeElement?.id).toBe('blockBody')
})

it('returns focus to the trigger after closing', async () => {
  const trigger = track(addButton('trigger'))
  const wrapper = await mountAnimated(false)
  await wrapper.setProps({ open: true })
  await flushPromises()
  await entered()
  expect(document.activeElement?.id).toBe('blockHeader')
  await wrapper.setProps({ open: false })
  await left()
  expect(document.activeElement).toBe(trigger)
})

it('returns focus to the trigger when closed during the opening animation', async () => {
  const trigger = track(addButton('trigger'))
  const wrapper = await mountAnimated(false)
  await wrapper.setProps({ open: true })
  await wrapper.setProps({ open: false })
  await left()
  expect(document.activeElement).toBe(trigger)
})

it('keeps the trigger when reopened during the closing animation', async () => {
  const trigger = track(addButton('trigger'))
  const wrapper = await mountAnimated(false)
  await wrapper.setProps({ open: true })
  await flushPromises()
  await entered()
  $('blockClose').focus()
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  await entered()
  expect(document.activeElement?.id).toBe('blockHeader')
  await wrapper.setProps({ open: false })
  await left()
  expect(document.activeElement).toBe(trigger)
})

// 「轉為區塊」：按鈕已隨表單內容移除，表單外框還在離場，動畫結束時 antd 才把焦點還給開表單前的元素
const openFromForm = async () => {
  const form = track(document.body.appendChild(document.createElement('div')))
  form.className = 'ant-modal-wrap'
  const wrapper = await mountAnimated(false)
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(document.activeElement?.id).toBe('blockHeader')
  return { form, wrapper }
}

it('takes focus back when the closing form hands it to the page, and returns it there on close', async () => {
  const { form, wrapper } = await openFromForm()
  const origin = track(addButton('origin'))
  expect(document.activeElement?.id).toBe('blockHeader')
  form.style.display = 'none'
  await entered()
  await wrapper.setProps({ open: false })
  await left()
  expect(document.activeElement).toBe(origin)
})

it('gives focus back to the field the user moved to, not the title', async () => {
  await openFromForm()
  $('blockBody').focus()
  track(addButton('origin'))
  expect(document.activeElement?.id).toBe('blockBody')
})

it('leaves focus in another dialog alone while the form is closing', async () => {
  await openFromForm()
  const confirm = track(document.body.appendChild(document.createElement('div')))
  confirm.className = 'ant-modal-wrap'
  const ok = addButton('ok', confirm)
  expect(document.activeElement).toBe(ok)
})

it('stops watching focus once the form is hidden', async () => {
  const { form } = await openFromForm()
  form.style.display = 'none'
  const later = track(addButton('later'))
  expect(document.activeElement).toBe(later)
})

it('stops watching focus once the editor closes', async () => {
  const { wrapper } = await openFromForm()
  await wrapper.setProps({ open: false })
  const later = track(addButton('later'))
  expect(document.activeElement).toBe(later)
})
