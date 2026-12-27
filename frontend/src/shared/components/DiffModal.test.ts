/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import DiffModal from './DiffModal.vue'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

const props = { open: true, title: 'Compare', before: 'old', after: 'new', baseTextName: 'Original', newTextName: 'Updated' }

function stubDiff() {
  vi.stubGlobal('difflib', {
    stringAsLines: (text: string) => text.split('\n'),
    SequenceMatcher: class {
      get_opcodes() { return [] }
    },
  })
  const buildView = vi.fn(({ baseTextLines }: { baseTextLines: string[] }) => {
    const table = document.createElement('table')
    table.insertRow().insertCell().appendChild(document.createTextNode(baseTextLines.join('\n')))
    return table
  })
  vi.stubGlobal('diffview', { buildView })
  return buildView
}

/** 載入正式頁面用的 jsdifflib，拿到真正的表格結構 */
function stubVendorDiff() {
  for (const name of ['difflib', 'diffview']) {
    const source = readFileSync(resolve(process.cwd(), '../src/main/resources/static/lib/jsdifflib', name + '.js'), 'utf8')
    vi.stubGlobal(name, new Function(`${source};return ${name}`)())
  }
}

const style = readFileSync(resolve(process.cwd(), 'src/shared/components/DiffModal.vue'), 'utf8').split('<style scoped>')[1]
/** 取出 <style> 裡某個選擇器（逐字相同）的宣告 */
function rule(selector: string) {
  const start = style.indexOf('\n' + selector + ' {')
  expect(start, selector).toBeGreaterThan(-1)
  return style.slice(start, style.indexOf('}', start))
}
const cellCounts = () => [...document.querySelectorAll('.diff-output tbody tr')].map(row => row.children.length)

it('passes column titles', async () => {
  const buildView = stubDiff()
  mount(DiffModal, { props })
  await flushPromises()

  expect(buildView).toHaveBeenCalledWith(expect.objectContaining({
    baseTextName: 'Original',
    newTextName: 'Updated',
    viewType: 1,
  }))
})

it('missing difflib shows errorInfo', async () => {
  mount(DiffModal, { props })
  await flushPromises()
  expect(document.querySelector('.diff-output')?.textContent).toBe('commonStr.errorInfo')
})

it('content uses text nodes', async () => {
  stubDiff()
  const before = '<img src=x>'
  mount(DiffModal, { props: { ...props, before } })
  await flushPromises()

  expect(document.querySelector('.diff-output td')?.textContent).toBe(before)
  expect(document.querySelector('.diff-output img')).toBeNull()
})

it('renders separate columns when requested', async () => {
  const buildView = stubDiff()
  mount(DiffModal, { props: { ...props, sideBySide: true } })
  await flushPromises()
  expect(buildView).toHaveBeenCalledWith(expect.objectContaining({ viewType: 0 }))
})

it('diff modal has title close button and no wrap', async () => {
  stubDiff()
  const wrapper = mount(DiffModal, { props })
  await flushPromises()

  const modal = document.querySelector<HTMLElement>('.diff-modal .ant-modal')!
  expect(modal.style.width).toBe('1560px')
  expect(modal.style.maxWidth).toBe('calc(100vw - 24px)')
  const output = modal.querySelector('.diff-output')!
  const title = document.getElementById(output.getAttribute('aria-labelledby')!)
  expect(title?.textContent).toBe('Compare')
  expect(title?.closest('.ant-modal-title')).not.toBeNull()
  expect(output.getAttribute('role')).toBe('region')
  expect(output.getAttribute('tabindex')).toBe('0')

  const buttons = modal.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')
  expect([...buttons].map(button => button.textContent)).toEqual(['commonStr.close'])
  expect(modal.querySelector('.ant-modal-close')).not.toBeNull()
  buttons[0].click()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('labels each open diff modal with its own title', async () => {
  stubDiff()
  mount({
    components: { DiffModal },
    setup: () => ({ props }),
    template: '<DiffModal v-bind="props" title="First" /><DiffModal v-bind="props" title="Second" />',
  })
  await flushPromises()

  const titles = [...document.querySelectorAll('.diff-output')]
    .map(output => document.getElementById(output.getAttribute('aria-labelledby')!)?.textContent)
  expect(titles).toEqual(['First', 'Second'])
})

it('diff area is the only scroller inside the height limit', () => {
  expect(rule(':global(.diff-modal .ant-modal-content)')).toContain('max-height: min(820px, calc(100vh - 24px));')
  expect(rule(':global(.diff-modal .ant-modal-body)')).toMatch(/flex: 1 1 auto;\s*min-height: 0;/)
  expect(rule('.diff-output')).toContain('overflow: auto;')
  expect(style.match(/overflow/g)).toHaveLength(1)
  expect(style).not.toContain('90vh')
})

it('diff table keeps long lines whole with a 42px line number column', () => {
  const table = rule('.diff-output :deep(table.diff)')
  for (const value of ['width: max-content;', 'min-width: max(100%, 1000px);', 'font-size: 12px;', 'line-height: 20px;', 'white-space: pre;']) {
    expect(table).toContain(value)
  }
  expect(rule('.diff-output :deep(table.diff.inlinediff tbody tr th)')).toContain('width: 42px;')
  expect(style).not.toMatch(/table-layout|pre-wrap|text-overflow/)
})

it('side by side columns are equal', async () => {
  stubVendorDiff()
  mount(DiffModal, { props: { ...props, before: 'a\nb', after: 'a\nc\nd', sideBySide: true } })
  await flushPromises()

  const table = document.querySelector('.diff-output table')!
  expect(table.className).toBe('diff')
  expect(cellCounts()).toEqual([4, 4, 4])
  const grid = rule('.diff-output :deep(table.diff:not(.inlinediff))')
  expect(grid).toContain('display: grid;')
  expect(grid).toContain('grid-template-columns: minmax(42px, max-content) 1fr minmax(42px, max-content) 1fr;')
  expect(rule('.diff-output :deep(table.diff:not(.inlinediff) :is(thead, tbody, tr))')).toContain('display: contents;')
  expect(rule('.diff-output :deep(table.diff:not(.inlinediff) tbody th.author)')).toContain('grid-column: 1 / -1;')
})

it('inline diff stays inline', async () => {
  stubVendorDiff()
  mount(DiffModal, { props: { ...props, before: 'a\nb', after: 'a\nc\nd' } })
  await flushPromises()

  const table = document.querySelector('.diff-output table')!
  expect(table.className).toBe('diff inlinediff')
  expect(table.querySelectorAll('thead th')).toHaveLength(3)
  // 取代的行數不同時，jsdifflib 會留下沒有儲存格的 tr
  expect(cellCounts()).toEqual([3, 3, 0, 3, 3])
  // 並排用的 grid 規則不可以套到單欄
  const grids = style.match(/[^{}]*\{[^{}]*(?:grid|display: contents)[^{}]*\}/g)!
  expect(grids.length).toBeGreaterThan(0)
  expect(grids.every(block => block.includes(':not(.inlinediff)'))).toBe(true)
})

it('missing difflib keeps title and close', async () => {
  const wrapper = mount(DiffModal, { props })
  await flushPromises()

  const output = document.querySelector('.diff-output')!
  expect(output.textContent).toBe('commonStr.errorInfo')
  expect(document.getElementById(output.getAttribute('aria-labelledby')!)?.textContent).toBe('Compare')
  const button = document.querySelector<HTMLButtonElement>('.ant-modal-footer button')!
  expect(button.textContent).toBe('commonStr.close')
  button.click()
  expect(wrapper.emitted('close')).toHaveLength(1)
})
