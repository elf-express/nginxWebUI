/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import ConnectivityModal from './ConnectivityModal.vue'
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
it('renders columns, literal data and summary', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const row = { server: '<b>x</b>', location: '/test', destination: 'host', status: 'OK' }
  const w = mount(ConnectivityModal, { props: { open: true, results: [row, { ...row, status: 'FAIL' }] },
    global: { stubs: { AModal: { template: '<div><slot/></div>' } } } })
  expect(w.findAll('th').map(th => th.text())).toEqual(['confStr.testConnServer','confStr.testConnLocation','confStr.testConnDest','confStr.testConnStatus'])
  expect(w.get('.conn-fail').text()).toContain('FAIL')
  expect(w.text()).toContain('1 OK / 1 FAIL')
  expect(w.text()).toContain('<b>x</b>')
  expect(w.find('b').exists()).toBe(false)
})

const long = {
  server: 'a-very-long-server-name-for-truncation.internal.example.com :8443',
  location: '/api -> <b>upstream</b>',
  destination: 'https://a-very-long-destination.internal.example.com:18443/some/path',
  status: 'FAIL',
}
// 用真的 Modal（內容傳送到 body），才看得到寬度、標題與 tooltip
function open(results = [{ server: 'example.com :443', location: '/', destination: '10.0.0.1:80', status: 'OK' }, long]) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  mount(ConnectivityModal, { props: { open: true, results }, attachTo: document.body })
  return document.querySelector<HTMLElement>('.ant-modal')!
}
const bodyRows = (modal: HTMLElement) => [...modal.querySelectorAll('tbody tr.ant-table-row')]

it('connectivity modal is 1040 wide with fixed columns', () => {
  const modal = open()
  expect(modal.style.width).toBe('1040px')
  expect(modal.style.maxWidth).toBe('calc(100vw - 24px)')
  // 沒有副標：標題列只有標題
  expect(modal.querySelector('.ant-modal-header')!.textContent).toBe('confStr.testConn')

  const table = modal.querySelector('table')!
  expect(table.style.tableLayout).toBe('fixed')
  // Table 的 scroll.x 產生 width 880px 加 min-width 100%，效果等於寬 100%、最少 880px
  expect([table.style.width, table.style.minWidth]).toEqual(['880px', '100%'])
  expect(table.parentElement!.style.overflowX).toBe('auto')
  expect([...table.querySelectorAll('col')].map(col => col.style.width)).toEqual(['29%', '20%', '35%', '16%'])
  expect(bodyRows(modal).map(row => (row.lastElementChild as HTMLElement).style.textAlign)).toEqual(['center', 'center'])

  const style = readFileSync(resolve(process.cwd(), 'src/pages/conf/ConnectivityModal.vue'), 'utf8').split('<style scoped>')[1]
  expect(style).toContain(':deep(.ant-table-cell) { white-space: nowrap; }')
  expect(style).toContain('.conn-text { overflow: hidden; text-overflow: ellipsis; }')
  expect(style).toContain('.conn-server { font-weight: 500; }')
  expect(style).toMatch(/\.conn-location, \.conn-destination \{ font: 12px\/[\d.]+ [^;]*monospace; \}/)
})
it('truncated cell shows full text on focus', async () => {
  const modal = open()
  const [okRow, failRow] = bodyRows(modal)
  const cells = [...failRow.querySelectorAll<HTMLElement>('.conn-text')]
  const texts = [long.server, long.location, long.destination]
  const shown = () => [...document.querySelectorAll<HTMLElement>('.ant-tooltip')]
    .filter(el => el.style.display !== 'none').map(el => el.textContent)

  // 沒被截斷的列也一樣；狀態欄不用
  expect(okRow.querySelectorAll('.conn-text[tabindex="0"]')).toHaveLength(3)
  expect(cells.map(cell => [cell.textContent, cell.getAttribute('tabindex')])).toEqual(texts.map(text => [text, '0']))
  expect(failRow.lastElementChild!.querySelector('[tabindex]')).toBeNull()

  // 像按 Tab 一樣逐格移動焦點，最後移到關閉鈕
  for (const [i, cell] of cells.entries()) {
    cell.focus()
    await vi.waitFor(() => expect(shown()).toEqual([texts[i]]))
  }
  modal.querySelector<HTMLElement>('.ant-modal-footer button')!.focus()
  await vi.waitFor(() => expect(shown()).toEqual([]))

  for (const [i, cell] of cells.entries()) {
    cell.dispatchEvent(new MouseEvent('mouseenter'))
    await vi.waitFor(() => expect(shown()).toEqual([texts[i]]))
    cell.dispatchEvent(new MouseEvent('mouseleave'))
    await vi.waitFor(() => expect(shown()).toEqual([]))
  }
  // 原文當純文字顯示，不解析成 HTML
  expect(document.querySelector('.ant-tooltip b')).toBeNull()
})
