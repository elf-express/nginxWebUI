import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { setMessages } from '../../shared/i18n'
import LogTable from './LogTable.vue'

const ERROR_LINE = '2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"'
const ERROR_CELLS = ['2026/12/27 10:52:16', 'error', '31#31', 'invalid PID number "" in "/run/nginx/nginx.pid"']
const ACCESS_LINE =
  '192.168.25.23 - - [27/Dec/2026:16:07:56 +0800] "POST /register HTTP/1.1" 404 18 "-" "claude-code/2.1.358" "-" "-" "-" "-" "mcp.8591.cc.cd"'
const ACCESS_CELLS = [
  '27/Dec/2026:16:07:56 +0800', '192.168.25.23', 'POST', '/register', '404', '18 logStr.unitByte', '-',
  'claude-code/2.1.358', 'mcp.8591.cc.cd',
]
const COMBINED_LINE = '10.0.0.5 - - [27/Dec/2026:16:07:56 +0800] "GET / HTTP/1.1" 200 612 "-" "curl/8.7.1"'
const CONTINUATION = "lua entry thread aborted: runtime error: crowdsec.lua:132: attempt to index a nil value (global 'crowdsec')"

let wrapper: VueWrapper
function render(role: 'access' | 'error', lines: string[]): void {
  wrapper = mount(LogTable, { props: { role, lines, wrap: false } })
}
const headers = () => wrapper.findAll('th[scope="col"]').map((th) => th.text())
const rows = () => wrapper.findAll('[data-testid="log-row"]')
const kinds = () => rows().map((row) => row.attributes('data-kind'))
// textContent instead of text(), which trims.
const cells = (row: DOMWrapper<Element>) => row.findAll('td').map((td) => td.element.textContent)
const rawTexts = () => wrapper.findAll('[data-testid="raw-text"]').map((raw) => raw.element.textContent)

// No messages are set unless a test sets them, so t() returns the key.
afterEach(() => {
  wrapper.unmount()
  setMessages({})
})

describe('LogTable', () => {
  it('error role renders four column headers', () => {
    render('error', [ERROR_LINE, '2026/12/27 10:52:17 [trace] 31#31: something happened'])

    expect(headers()).toEqual(['logStr.colTime', 'logStr.colLevel', 'logStr.colProcess', 'logStr.colMessage'])
    expect(kinds()).toEqual(['parsed', 'parsed'])
    expect(cells(rows()[0])).toEqual(ERROR_CELLS)
    expect(rows()[0].get('[data-tone]').attributes('data-tone')).toBe('error')
    expect(rows()[0].get('[data-tone]').text()).toBe('error')
    expect(rows()[1].get('[data-tone]').attributes('data-tone')).toBe('other')
    expect(rows()[1].get('[data-tone]').text()).toBe('trace')
  })

  it('access role renders nine column headers', () => {
    // Act
    render('access', [ACCESS_LINE, COMBINED_LINE])

    // Assert
    expect(headers()).toEqual([
      'logStr.colTime', 'logStr.colIp', 'logStr.colMethod', 'logStr.colPath', 'logStr.colStatus', 'logStr.colSize',
      'logStr.colReferer', 'logStr.colUserAgent', 'logStr.colHost',
    ])
    expect(cells(rows()[0])).toEqual(ACCESS_CELLS)
    expect(rows()[0].get('[data-tone]').attributes('data-tone')).toBe('4xx')
    expect(rows()[0].get('[data-tone]').text()).toBe('404')
    expect(cells(rows()[1])).toHaveLength(9)
    expect(cells(rows()[1])[8]).toBe('\u2014')
  })

  it('only an empty referer and a missing host are muted', () => {
    const noMethod = '10.0.0.5 - - [27/Dec/2026:16:07:56 +0800] "garbage" 400 - "https://a.test/" "-" "-" "-" "-" "-" "a.test"'

    render('access', [COMBINED_LINE, ACCESS_LINE, noMethod])

    const muted = rows().map((row) => row.findAll('td').flatMap((td, index) => (td.classes('muted') ? [index] : [])))
    expect(muted).toEqual([[6, 8], [6], []])
    expect(cells(rows()[0]).slice(6)).toEqual(['-', 'curl/8.7.1', '\u2014'])
  })

  it('unrecognised lines stay as raw rows', () => {
    // Arrange
    setMessages({ 'logStr.unparsedNotice': '{0} lines shown as raw text' })
    const lines = [...Array<string>(5).fill(ERROR_LINE), CONTINUATION, ...Array<string>(5).fill(ERROR_LINE)]

    // Act
    render('error', lines)

    // Assert
    expect(rows()).toHaveLength(11)
    expect(kinds().filter((kind) => kind === 'parsed')).toHaveLength(10)
    const raw = rows()[5]
    expect(raw.attributes('data-kind')).toBe('raw')
    expect(raw.findAll('td')).toHaveLength(1)
    expect(raw.get('td').attributes('colspan')).toBe('4')
    expect(raw.get('[title="logStr.rawLineHint"]').text()).toBe('logStr.rawLine')
    expect(rawTexts()).toEqual([CONTINUATION])
    expect(wrapper.get('[data-testid="unparsed-notice"]').text()).toBe('1 lines shown as raw text')
  })

  it.each([
    ['error', ERROR_LINE],
    ['access', ACCESS_LINE],
  ] as const)('no notice when every line parses: %s', (role, line) => {
    render(role, [line, line])

    expect(kinds()).toEqual(['parsed', 'parsed'])
    expect(wrapper.find('[data-testid="unparsed-notice"]').exists()).toBe(false)
  })

  it('all raw keeps the headers', () => {
    const lines = ['{"status":200,"request":"GET / HTTP/1.1"}', '{"status":404,"request":"GET /x HTTP/1.1"}']

    render('access', lines)

    expect(headers()).toHaveLength(9)
    expect(kinds()).toEqual(['raw', 'raw'])
    expect(rows().map((row) => row.get('td').attributes('colspan'))).toEqual(['9', '9'])
    expect(rawTexts()).toEqual(lines)
  })

  it('markup in a line is shown as text', () => {
    const line = ' \t<script>bad()</script>\t '

    render('error', [line, `2026/12/27 10:52:16 [error] 31#31: ${line}`])

    expect(wrapper.find('script').exists()).toBe(false)
    expect(rawTexts()).toEqual([line])
    expect(cells(rows()[1])[3]).toBe(line)
  })

  it('rows follow the given lines', async () => {
    render('error', [ERROR_LINE, CONTINUATION, ERROR_LINE])

    await wrapper.setProps({ lines: ['first raw line', '2026/12/28 01:02:03 [warn] 7#7: second'] })

    expect(kinds()).toEqual(['raw', 'parsed'])
    expect(rawTexts()).toEqual(['first raw line'])
    expect(cells(rows()[1])).toEqual(['2026/12/28 01:02:03', 'warn', '7#7', 'second'])
  })

  it.each([
    ['error with CR', 'error', `${ERROR_LINE}\r`, ERROR_CELLS],
    ['error with CR LF', 'error', `${ERROR_LINE}\r\n`, ERROR_CELLS],
    ['access with CR', 'access', `${ACCESS_LINE}\r`, ACCESS_CELLS],
  ] as const)('a line ending does not stop a line from splitting: %s', (_name, role, line, expected) => {
    render(role, [line])

    expect(kinds()).toEqual(['parsed'])
    expect(cells(rows()[0])).toEqual(expected)
  })

  it('a raw row keeps the line ending of the original line', () => {
    render('error', [`${CONTINUATION}\r`])

    expect(rawTexts()).toEqual([`${CONTINUATION}\r`])
  })

  // The page freezes a selection by keeping the same lines; it survives only if the text nodes do too.
  it('keeps the text nodes when the lines stay the same', async () => {
    render('error', [ERROR_LINE, CONTINUATION])
    const message = rows()[0].findAll('td')[3].element.firstChild
    const raw = wrapper.get('[data-testid="raw-text"]').element.firstChild

    await wrapper.setProps({ wrap: true })

    expect(message).not.toBeNull()
    expect(rows()[0].findAll('td')[3].element.firstChild).toBe(message)
    expect(wrapper.get('[data-testid="raw-text"]').element.firstChild).toBe(raw)
  })
})
