/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import CodePane from './CodePane.vue'

enableAutoUnmount(afterEach)

const CONF = 'server {\n\tlisten 80;\n\n    server_name <b>a.test</b>;\n}'
// 選取範圍要在文件裡才算數，前後放別的文字才看得出有沒有選到外面
function show(text: string) {
  const host = document.body.appendChild(document.createElement('div'))
  host.append('before')
  const pane = mount(CodePane, { props: { text, ariaLabel: 'Preview' }, attachTo: host })
  host.append('after')
  return pane
}
const press = (el: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(event)
  return event
}
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

it('content is a focusable named region that cannot be edited', () => {
  const content = show(CONF).get('.code-text')
  expect(content.attributes()).toMatchObject({ tabindex: '0', role: 'region', 'aria-label': 'Preview' })
  expect(content.element.matches('input, textarea, [contenteditable]')).toBe(false)
  // 原文照顯示，不當成標記
  expect(content.element.textContent).toBe(CONF)
  expect(content.element.children).toHaveLength(0)
})

it.each([
  ['every line', CONF, '1\n2\n3\n4\n5'],
  ['empty text', '', '1'],
  // 結尾換行之後沒有東西，畫面不會多一行，行號也不多一個
  ['trailing newline', 'a\nb\n', '1\n2'],
  ['trailing blank line', 'a\n\n', '1\n2'],
  ['CRLF', 'a\r\nb\r\n', '1\n2'],
])('line numbers: %s', (_name, text, numbers) => {
  const pane = show(text)
  expect(pane.get('.code-lines').attributes('aria-hidden')).toBe('true')
  expect(pane.get('.code-lines').element.textContent).toBe(numbers)
  expect(pane.get('.code-text').element.textContent).toBe(text)
})

it('line numbers follow the text', async () => {
  const pane = show('')
  await pane.setProps({ text: 'a\nb' })
  expect(pane.get('.code-lines').element.textContent).toBe('1\n2')
})

it.each([
  ['Ctrl+A', { key: 'a', ctrlKey: true }],
  ['Cmd+A', { key: 'a', metaKey: true }],
  ['Ctrl+A with caps lock', { key: 'A', ctrlKey: true }],
])('copying preview text excludes line numbers (%s)', (_name, init) => {
  for (const text of [CONF, 'a\r\nb\r\n']) {
    const pane = show(text)
    const event = press(pane.get('.code-text').element, init)
    expect(event.defaultPrevented).toBe(true)
    expect(window.getSelection()!.toString()).toBe(text)
  }
})

// 瀏覽器複製時會丟掉最後一個換行，jsdom 沒有這個行為，所以直接驗放進剪貼簿的字
function copy(el: Element, start: [Node, number], end: [Node, number]) {
  const range = document.createRange()
  range.setStart(...start)
  range.setEnd(...end)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  const setData = vi.fn()
  const event = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData: { setData } })
  el.dispatchEvent(event)
  return { calls: setData.mock.calls, prevented: event.defaultPrevented }
}

it.each([['LF', 'a\nb\n'], ['CRLF', 'a\r\nb\r\n']])('copies the exact text with its last newline (%s)', (_name, text) => {
  const content = show(text).get('.code-text').element
  const node = content.firstChild!
  expect(copy(content, [content, 0], [content, 1])).toEqual({ calls: [['text/plain', text]], prevented: true })
  expect(copy(content, [node, 0], [node, 1])).toEqual({ calls: [['text/plain', 'a']], prevented: true })
})

it('leaves an empty or outside selection to the browser', () => {
  const pane = show('a\nb\n')
  const content = pane.get('.code-text').element
  const untouched = { calls: [], prevented: false }
  expect(copy(content, [content, 0], [content, 0])).toEqual(untouched)
  // 從行號拖進內容：交給瀏覽器，行號因為 user-select: none 不會被複製
  expect(copy(content, [pane.get('.code-lines').element, 0], [content, 1])).toEqual(untouched)
})

it('other keys keep their default action', () => {
  const content = show(CONF).get('.code-text').element
  for (const init of [{ key: 'a' }, { key: 'c', ctrlKey: true }, { key: 'ArrowDown' }, { key: 'End' }]) {
    expect(press(content, init).defaultPrevented, init.key).toBe(false)
  }
  expect(window.getSelection()!.toString()).toBe('')
})

it('line numbers scroll with the content', () => {
  const pane = show(CONF)
  const content = pane.get('.code-text').element
  content.scrollTop = 40
  content.dispatchEvent(new Event('scroll'))
  expect(pane.get('.code-lines').element.scrollTop).toBe(40)
})

// jsdom 不排版，寫在 <style> 的數值改讀元件原始檔比對
const source = readFileSync(resolve(process.cwd(), 'src/shared/components/CodePane.vue'), 'utf8')
const cssRule = (selector: string) => source.split(`\n${selector} {`)[1]?.split('}')[0] ?? ''

it('12/20 monospace, no wrapping, 42px gutter and a single scroll container', () => {
  expect(cssRule('.code-pane')).toContain('flex: 1;')
  expect(cssRule('.code-pane')).toContain('min-height: 0;')
  expect(cssRule('.code-lines, .code-text')).toMatch(/font: 12px\/20px ui-monospace, .+ monospace;/)
  expect(cssRule('.code-lines, .code-text')).toContain('white-space: pre;')
  expect(cssRule('.code-lines')).toContain('min-width: 42px;')
  expect(cssRule('.code-lines')).toContain('box-sizing: border-box;')
  expect(cssRule('.code-lines')).toContain('overflow: hidden;')
  expect(cssRule('.code-lines')).toContain('user-select: none;')
  expect(cssRule('.code-text')).toContain('min-width: 0;')
  expect(cssRule('.code-text')).toContain('overflow: auto;')
  expect(source.match(/overflow(-[xy])?: (auto|scroll)/g)).toHaveLength(1)
})

it('keyboard focus is visible', () => {
  expect(cssRule('.code-text:focus-visible')).toMatch(/outline: 2px solid #\w+;/)
})
