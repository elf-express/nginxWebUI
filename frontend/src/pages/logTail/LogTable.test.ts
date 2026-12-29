import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMessages, setMessages } from '../../shared/i18n'
import LogTable from './LogTable.vue'

vi.mock('../../shared/http', () => ({ get: vi.fn(async () => ({ lang: 'zh_TW', messages: {} })) }))

const ERROR_LINE = '2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"'
const ERROR_CELLS = ['2026-12-27 10:52', 'error', '31#31', 'invalid PID number "" in "/run/nginx/nginx.pid"']
const ACCESS_LINE =
  '192.168.25.23 - - [27/Dec/2026:16:07:56 +0800] "POST /register HTTP/1.1" 404 18 "-" "claude-code/2.1.358" "-" "-" "-" "-" "mcp.8591.cc.cd"'
const ACCESS_CELLS = [
  '2026-12-27 16:07', '192.168.25.23', 'POST', '/register', '404', '18 logStr.unitByte', '-',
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

const IPV6_LINE = '2001:db8:85a3:1234:5678:8a2e:370:7334 - - [27/Dec/2026:16:07:56 +0800] "GET /a HTTP/1.1" 200 612 "-" ' +
  '"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"'
const ACCESS_LABELS = [
  'logStr.colTime', 'logStr.colIp', 'logStr.colMethod', 'logStr.colPath', 'logStr.colStatus', 'logStr.colSize',
  'logStr.colReferer', 'logStr.colUserAgent', 'logStr.colHost',
]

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

  it('shows the time to the minute', () => {
    render('error', [ERROR_LINE])

    expect(cells(rows()[0])[0]).toBe('2026-12-27 10:52')
  })

  it('shows the country after the IP', async () => {
    await loadMessages()

    render('access', [
      '203.0.113.7 - - [27/Dec/2026:16:07:56 +0800] "GET / HTTP/1.1" 200 612 "-" "curl/8.7.1" "TW" "-" "-" "-" "a.test"',
    ])

    const shown = cells(rows()[0])
    expect(shown[0]).toBe('2026-12-27 16:07')
    expect(shown[1]).toBe('203.0.113.7 TW 台灣')
    expect(shown).toHaveLength(9)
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
    expect(cells(rows()[1])).toEqual(['2026-12-28 01:02', 'warn', '7#7', 'second'])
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

describe('LogTable layout', () => {
  const observers: Observer[] = []
  class Observer {
    observe = vi.fn()
    disconnect = vi.fn()
    constructor(readonly callback: ResizeObserverCallback) {
      observers.push(this)
    }
  }

  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal('ResizeObserver', Observer)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  async function resizeTo(width: number): Promise<void> {
    const [observer] = observers
    observer.callback([{ contentRect: { width } } as ResizeObserverEntry], observer as unknown as ResizeObserver)
    await nextTick()
  }
  const hasTable = () => wrapper.find('[data-testid="log-table"]').exists()
  const cards = () => wrapper.findAll('[data-testid="log-card"]')
  const labels = (card: DOMWrapper<Element>) => card.findAll('dt').map((dt) => dt.text())
  const values = (card: DOMWrapper<Element>) => card.findAll('dd').map((dd) => dd.element.textContent)
  const titles = (selector: string) => wrapper.findAll(selector).map((cell) => cell.attributes('title'))

  it('wrap off truncates and puts the full value in title', async () => {
    // Arrange
    render('access', [IPV6_LINE, 'a raw line'])
    const [parsed, raw] = rows()

    // Assert
    const shown = cells(parsed)
    expect(shown[1]).toBe('2001:db8:85a3:1234:5678:8a2e:370:7334')
    expect(shown[7]).toMatch(/^Mozilla.*Safari\/537\.36$/)
    expect(parsed.findAll('td').map((td) => td.attributes('title'))).toEqual(shown)
    expect(shown[5]).toBe('612 logStr.unitByte')
    expect(raw.get('td').attributes('title')).toBeUndefined()
    expect(wrapper.get('[data-testid="log-table"]').classes('wrap-lines')).toBe(false)
    expect(wrapper.find('[tabindex]').exists()).toBe(false)

    // Act
    await wrapper.setProps({ wrap: true })

    // Assert
    expect(titles('tbody td').every((title) => title === undefined)).toBe(true)
    expect(wrapper.get('[data-testid="log-table"]').classes('wrap-lines')).toBe(true)
    expect(wrapper.find('[tabindex]').exists()).toBe(false)
  })

  // The stylesheet lets these two kinds of cell show their whole value; a browser has to check the rest.
  it.each([
    ['access', ACCESS_LINE, [2], [5]],
    ['error', ERROR_LINE, [], []],
  ] as const)('only the method and the size are marked as never cut: %s', (role, line, method, number) => {
    render(role, [line])

    const marked = (kind: string) => rows()[0].findAll('td').flatMap((td, index) => (td.classes(kind) ? [index] : []))
    expect(marked('method')).toEqual(method)
    expect(marked('number')).toEqual(number)
  })

  it('cards keep every field with its label', async () => {
    // Arrange
    render('access', [ACCESS_LINE, CONTINUATION])

    // Act
    await resizeTo(750)

    // Assert
    expect(hasTable()).toBe(false)
    expect(rows()).toHaveLength(0)
    expect(cards().map((card) => card.attributes('data-kind'))).toEqual(['parsed', 'raw'])
    expect(labels(cards()[0])).toEqual(ACCESS_LABELS)
    expect(values(cards()[0])).toEqual(ACCESS_CELLS)
    expect(cards()[0].get('[data-tone]').attributes('data-tone')).toBe('4xx')
    expect(cards()[1].text()).toBe(`logStr.rawLine${CONTINUATION}`)
    expect(cards()[1].find('dl').exists()).toBe(false)
    expect(rawTexts()).toEqual([CONTINUATION])
    expect(wrapper.find('[data-testid="unparsed-notice"]').exists()).toBe(true)
  })

  it.each([
    ['error', 750, 0, 1, ERROR_LINE],
    ['error', 360, 1, 0, ERROR_LINE],
    ['access', 360, 1, 0, ACCESS_LINE],
    ['access', 910, 0, 1, ACCESS_LINE],
  ] as const)('the role and the width pick the layout: %s at %i', async (role, width, cardCount, rowCount, line) => {
    render(role, [line])

    await resizeTo(width)

    expect(cards()).toHaveLength(cardCount)
    expect(rows()).toHaveLength(rowCount)
    expect(hasTable()).toBe(rowCount === 1)
  })

  it('error cards keep the four fields', async () => {
    render('error', [ERROR_LINE])

    await resizeTo(360)

    expect(labels(cards()[0])).toEqual(['logStr.colTime', 'logStr.colLevel', 'logStr.colProcess', 'logStr.colMessage'])
    expect(values(cards()[0])).toEqual(ERROR_CELLS)
  })

  it('cards follow wrap like the table does', async () => {
    // Arrange
    render('access', [IPV6_LINE, CONTINUATION])
    await resizeTo(360)
    const agent = cards()[0].findAll('dd')[7].get('span').element.firstChild
    const raw = wrapper.get('[data-testid="raw-text"]').element.firstChild

    // Assert
    expect(titles('dd')).toEqual(values(cards()[0]))
    expect(wrapper.get('[data-testid="log-cards"]').classes('wrap-lines')).toBe(false)
    expect(wrapper.find('[tabindex]').exists()).toBe(false)

    // Act
    await wrapper.setProps({ wrap: true })

    // Assert
    expect(titles('dd').every((title) => title === undefined)).toBe(true)
    expect(wrapper.get('[data-testid="log-cards"]').classes('wrap-lines')).toBe(true)
    expect(agent?.textContent).toMatch(/^Mozilla/)
    expect(cards()[0].findAll('dd')[7].get('span').element.firstChild).toBe(agent)
    expect(wrapper.get('[data-testid="raw-text"]').element.firstChild).toBe(raw)
  })

  it('measures the viewer frame', () => {
    // Arrange
    const frame = document.createElement('div')
    frame.className = 'log-tail-page'
    const host = frame.appendChild(document.createElement('div'))
    document.body.appendChild(frame)

    // Act
    wrapper = mount(LogTable, { props: { role: 'access', lines: [ACCESS_LINE], wrap: false }, attachTo: host })

    // Assert
    expect(observers).toHaveLength(1)
    expect(observers[0].observe.mock.calls).toEqual([[frame]])
  })

  it('measures itself without a viewer frame', () => {
    render('access', [ACCESS_LINE])

    expect(observers[0].observe.mock.calls).toEqual([[wrapper.element]])
  })

  it('falls back to the table without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined)

    render('access', [ACCESS_LINE])

    expect(rows()).toHaveLength(1)
    expect(cards()).toHaveLength(0)
  })

  it('a hidden viewer keeps its layout', async () => {
    render('access', [ACCESS_LINE])

    await resizeTo(0)
    expect(hasTable()).toBe(true)

    await resizeTo(750)
    await resizeTo(0)
    expect(cards()).toHaveLength(1)
  })

  // Rebuilding a cell would drop the selection in it.
  it.each([
    ['td', 910, 1200],
    ['dd', 750, 360],
  ])('a new width in the same layout keeps the text nodes: %s', async (selector, before, after) => {
    render('access', [ACCESS_LINE])
    await resizeTo(before)
    const text = wrapper.findAll(selector)[3].get('span').element.firstChild

    await resizeTo(after)

    expect(text?.textContent).toBe('/register')
    expect(wrapper.findAll(selector)[3].get('span').element.firstChild).toBe(text)
  })

  it('stops measuring when it is unmounted', () => {
    render('access', [ACCESS_LINE])

    wrapper.unmount()

    expect(observers[0].disconnect).toHaveBeenCalledTimes(1)
  })
})
