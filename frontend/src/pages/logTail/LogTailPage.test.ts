import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { setMessages, t } from '../../shared/i18n'
import LogTable from './LogTable.vue'
import LogTailPage from './LogTailPage.vue'
import { mountLogTail } from './main'
import { ApiError, SessionExpiredError, setRedirect } from '../../shared/http'

const { loadTail } = vi.hoisted(() => ({ loadTail: vi.fn() }))
vi.mock('./api', () => ({ loadTail }))

let wrapper: VueWrapper
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const lines = ['  <script>bad()</script>', '\tend']
const accessLine = (path: string) => `10.0.0.5 - - [27/Dec/2026:16:07:56 +0800] "GET ${path} HTTP/1.1" 200 612 "-" "curl/8.7.1"`
const errorLine = (message: string) => `2026/12/27 10:52:16 [error] 31#31: ${message}`
const data = (value = lines, state = 'ready', role = 'access') => ({ state, path: '/logs/access.log', lines: value, limit: 500, role })
const labels = {
  'logStr.viewerTitle': 'Log viewer', 'logStr.copyVisible': 'Copy visible lines',
  'logStr.pauseDisplay': 'Pause display', 'logStr.resumeDisplay': 'Resume display',
  'logStr.followLatest': 'Follow latest', 'logStr.wrapLines': 'Wrap lines',
  'logStr.logContent': 'Log content', 'logStr.manualCopy': 'Copy manually',
  'logStr.clipboardDenied': 'Clipboard unavailable. Copy the selected text manually.',
  'logStr.copied': 'Copied', 'logStr.emptyLog': 'The log is empty',
  'logStr.ready': 'Reading log', 'logStr.missing': 'Log file does not exist',
  'logStr.unreadable': 'Unable to read log file', 'logStr.retry': 'Retry',
  'logStr.loading': 'Loading log', 'logStr.toolbar': 'Log controls',
  'spaStr.reload': 'Reload',
  'logStr.visibleRange': 'Showing {0} lines (up to {1}); log excerpt only.',
}
const button = (name: string) => wrapper.get(`button[aria-label="${name}"]`)
async function render(props: { embedded?: boolean } = {}, slots: Record<string, string> = {}) {
  wrapper = mount(LogTailPage, { props: { id: 'saved-id', ...props }, slots, attachTo: document.body })
  await flushPromises()
}
// textContent instead of text(), which trims.
const rawTexts = () => wrapper.findAll('[data-testid="raw-text"]').map((raw) => raw.element.textContent)
const firstRaw = () => wrapper.get('[data-testid="raw-text"]').element
const table = () => wrapper.getComponent(LogTable)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setMessages(labels)
  loadTail.mockResolvedValue(data())
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } })
})
afterEach(() => {
  wrapper?.unmount()
  document.getSelection()?.removeAllRanges()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  setMessages({})
})

describe('LogTailPage', () => {
  it('literalMarkupDoesNotExecute: renders raw text in an accessible viewer', async () => {
    await render()

    expect(wrapper.get('h1').text()).toBe('Log viewer')
    expect(rawTexts()).toEqual(['  <script>bad()</script>', '\tend'])
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.get('[role="region"]').attributes('aria-label')).toBe('Log content')
    expect(loadTail).toHaveBeenCalledWith('saved-id', expect.any(String), expect.any(AbortSignal))
  })

  it('whitespaceAndWrap: preserves whitespace and toggles wrapping', async () => {
    // Arrange
    await render()
    expect(table().props('wrap')).toBe(false)
    // Act
    await wrapper.get('[role="switch"]').trigger('click')
    // Assert
    expect(table().props('wrap')).toBe(true)
    expect(wrapper.get('[data-testid="log-table"]').classes()).toContain('wrap-lines')
    expect(rawTexts()).toEqual(lines)
    expect(wrapper.get('[data-testid="visible-range"]').text()).toBe('Showing 2 lines (up to 500); log excerpt only.')
  })

  it('copyUsesVisibleSnapshot: copies frozen lines with LF and no final LF', async () => {
    // Arrange
    await render()
    await button('Pause display').trigger('click')
    loadTail.mockResolvedValue(data(['new background lines']))
    await vi.advanceTimersByTimeAsync(1000)
    // Act
    await button('Copy visible lines').trigger('click')
    await flushPromises()
    // Assert
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(lines.join('\n'))
    expect(wrapper.get('[data-testid="visible-range"]').text()).toBe('Showing 2 lines (up to 500); log excerpt only.')
    expect(wrapper.get('[role="status"]').text()).toContain('Copied')
    expect(rawTexts()).toEqual(lines)
  })

  it('clipboardDeniedShowsReadonlyTextarea: retains the clicked snapshot after async denial', async () => {
    // Arrange
    let reject!: (reason: unknown) => void
    vi.mocked(navigator.clipboard.writeText).mockImplementation(() => new Promise((_, no) => { reject = no }))
    await render()
    await button('Copy visible lines').trigger('click')
    loadTail.mockResolvedValue(data(['new snapshot']))
    await vi.advanceTimersByTimeAsync(1000)
    // Act
    reject(new Error('denied'))
    await flushPromises()
    // Assert
    const manualTextarea = wrapper.get('textarea').element as HTMLTextAreaElement
    expect(manualTextarea.readOnly).toBe(true)
    expect(manualTextarea.value).toBe(lines.join('\n'))
    expect(manualTextarea.selectionStart).toBe(0)
    expect(manualTextarea.selectionEnd).toBe(manualTextarea.value.length)
    expect(wrapper.get('[role="alert"]').text()).toContain('Clipboard unavailable')
  })

  it('falls back to manual copy when the Clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    await render()

    await button('Copy visible lines').trigger('click')
    await flushPromises()

    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(lines.join('\n'))
  })

  it('scrollUpAndSelectionFreeze: scroll up freezes text nodes while polling continues', async () => {
    // Arrange
    await render()
    const region = wrapper.get('[role="region"]')
    Object.defineProperties(region.element, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } })
    const node = firstRaw().firstChild
    // Act
    await region.trigger('scroll')
    loadTail.mockResolvedValue(data(['new background lines']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(firstRaw().firstChild).toBe(node)
    expect(rawTexts()).toEqual(lines)
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
  })

  it('keeps an active selection and its text node stable through background polling', async () => {
    // Arrange
    await render()
    const node = firstRaw().firstChild!
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, 5)
    document.getSelection()!.addRange(range)
    // Act
    document.dispatchEvent(new Event('selectionchange'))
    loadTail.mockResolvedValue(data(['latest']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(firstRaw().firstChild).toBe(node)
    expect(document.getSelection()!.toString()).toBe(lines[0].slice(0, 5))
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
  })

  it('toggles following off without stopping polling or replacing text nodes, then publishes latest when enabled', async () => {
    // Arrange
    await render()
    const node = firstRaw().firstChild
    expect(button('Follow latest').attributes('aria-pressed')).toBe('true')
    // Act
    await button('Follow latest').trigger('click')
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
    loadTail.mockResolvedValue(data(['latest background snapshot']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(rawTexts()).toEqual(lines)
    expect(firstRaw().firstChild).toBe(node)
    await button('Follow latest').trigger('click')
    expect(button('Follow latest').attributes('aria-pressed')).toBe('true')
    expect(rawTexts()).toEqual(['latest background snapshot'])
  })

  it('does not clear a viewer selection when explicitly disabling following', async () => {
    // Arrange
    await render()
    const range = document.createRange()
    range.selectNodeContents(firstRaw())
    document.getSelection()!.addRange(range)
    // Act
    await button('Follow latest').trigger('click')
    // Assert
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
    expect(document.getSelection()!.toString()).toBe(lines[0])
  })

  it('explicitFollowResumes: resumes only when both pause and follow permit publishing', async () => {
    // Arrange
    await render()
    const region = wrapper.get('[role="region"]')
    Object.defineProperties(region.element, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } })
    await region.trigger('scroll')
    await button('Pause display').trigger('click')
    loadTail.mockResolvedValue(data(['latest']))
    await vi.advanceTimersByTimeAsync(1000)
    // Act
    await button('Follow latest').trigger('click')
    // Assert
    expect(rawTexts()).toEqual(lines)
    await button('Resume display').trigger('click')
    await nextTick()
    expect(rawTexts()).toEqual(['latest'])
  })

  it.each([
    ['missing', 'Log file does not exist'], ['unreadable', 'Unable to read log file'], ['ready', 'The log is empty'],
  ])('missingVsEmptyVsError: distinguishes %s from other empty states', async (state, label) => {
    loadTail.mockResolvedValue(data([], state))

    await render()

    expect(wrapper.text()).toContain(label)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('shows a retry action after request errors without clearing the displayed snapshot', async () => {
    // Arrange
    await render()
    loadTail.mockRejectedValue(new Error('network'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.get('[role="alert"]').text()).toContain('commonStr.error')
    expect(rawTexts()).toEqual(lines)
    // Act
    loadTail.mockResolvedValue(data(['recovered']))
    await button('Retry').trigger('click')
    await flushPromises()
    // Assert
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(rawTexts()).toEqual(['recovered'])
  })

  it('node outdated shows reload instead of retry', async () => {
    // Arrange
    loadTail.mockRejectedValue(new ApiError('', 404))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, redirected: false, json: async () => ({
      success: true, obj: { brand: {}, node: { kind: 'remote' }, messages: { 'shellStr.nodeOutdated': 'Upgrade the node' } },
    }) }))
    await render()
    expect(wrapper.get('[role="alert"]').text()).toContain('Upgrade the node')
    expect(wrapper.get('[role="status"]').text()).toBe('')
    expect(wrapper.findAll('button[aria-label="Retry"]')).toHaveLength(0)
    const reloadButtons = wrapper.findAll('button').filter((item) => item.text() === 'Reload')
    expect(reloadButtons).toHaveLength(1)
    // jsdom's location.reload cannot be spied on, so replace the whole window
    const reload = vi.fn()
    vi.stubGlobal('window', Object.create(window, { location: { value: { reload } } }))
    // Act
    await reloadButtons[0].trigger('click')
    // Assert
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('ignores collapsed selections and selections outside the log region', async () => {
    // Arrange
    await render()
    document.dispatchEvent(new Event('selectionchange'))
    const range = document.createRange()
    range.selectNodeContents(wrapper.get('h1').element)
    document.getSelection()!.addRange(range)
    // Act
    document.dispatchEvent(new Event('selectionchange'))
    loadTail.mockResolvedValue(data(['latest']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(rawTexts()).toEqual(['latest'])
    expect(button('Follow latest').attributes('aria-pressed')).toBe('true')
  })

  it('explicit follow clears an active viewer selection before replacing its text', async () => {
    // Arrange
    await render()
    const range = document.createRange()
    range.selectNodeContents(firstRaw())
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    loadTail.mockResolvedValue(data(['latest']))
    await vi.advanceTimersByTimeAsync(1000)
    // Act
    await button('Follow latest').trigger('click')
    // Assert
    expect(document.getSelection()!.isCollapsed).toBe(true)
    expect(rawTexts()).toEqual(['latest'])
  })

  it('disables copying while loading and exposes the loading state', async () => {
    loadTail.mockReturnValue(new Promise(() => {}))
    await render()

    expect(button('Copy visible lines').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role="region"]').attributes('aria-busy')).toBe('true')
    expect(wrapper.text()).toContain('Loading log')
  })

  it('keeps copying available while polling', async () => {
    await render()
    loadTail.mockReturnValue(new Promise(() => {}))

    await vi.advanceTimersByTimeAsync(1000)

    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(button('Copy visible lines').attributes('disabled')).toBeUndefined()
  })

  it('keeps retry available while polling', async () => {
    await render()
    loadTail.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(button('Retry').attributes('disabled')).toBeUndefined()
    loadTail.mockReturnValue(new Promise(() => {}))

    await vi.advanceTimersByTimeAsync(1000)

    expect(loadTail).toHaveBeenCalledTimes(3)
    expect(button('Retry').attributes('disabled')).toBeUndefined()
  })

  it.each([
    ['error', true], ['access', false],
  ])('wrap defaults to on for error and off for access: %s', async (role, expected) => {
    loadTail.mockResolvedValue(data(lines, 'ready', role))

    await render()

    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe(String(expected))
    expect(table().props('wrap')).toBe(expected)
  })

  it.each([
    ['error', false], ['access', true],
  ])('a chosen wrap setting survives later polls: %s', async (role, chosen) => {
    // Arrange
    loadTail.mockResolvedValue(data(lines, 'ready', role))
    await render()
    await wrapper.get('[role="switch"]').trigger('click')
    // Act
    loadTail.mockResolvedValue(data(['latest'], 'ready', role))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(rawTexts()).toEqual(['latest'])
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe(String(chosen))
    expect(table().props('wrap')).toBe(chosen)
  })

  it('passes role and visible lines to the table', async () => {
    // Arrange
    const shown = [errorLine('first'), 'not a log line']
    loadTail.mockResolvedValue(data(shown, 'ready', 'error'))
    await render()
    await button('Pause display').trigger('click')
    // Act
    loadTail.mockResolvedValue(data([errorLine('hidden while paused')], 'ready', 'error'))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(table().props()).toEqual({ lines: shown, role: 'error', wrap: true })
    expect(wrapper.findAll('th')).toHaveLength(4)
  })

  // jsdom does no layout: the class stands for the full-page rules, measured in a real browser.
  it('embedded uses h2 and is not fixed', async () => {
    await render({ embedded: true })

    expect(wrapper.get('h2').text()).toBe('Log viewer')
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(wrapper.find('main').exists()).toBe(false)
    expect(wrapper.get('.log-tail-page').classes()).not.toContain('full-page')
    expect(rawTexts()).toEqual(lines)
  })

  it('standalone keeps h1', async () => {
    await render()

    expect(wrapper.get('h1').text()).toBe('Log viewer')
    expect(wrapper.find('h2').exists()).toBe(false)
    expect(wrapper.get('main').classes()).toEqual(expect.arrayContaining(['log-tail-page', 'full-page']))
  })

  it('emits the state of every response', async () => {
    // Arrange
    loadTail.mockImplementation(async () => data())
    await render()
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.emitted('state')).toEqual([['ready'], ['ready']])
    // Act
    await button('Pause display').trigger('click')
    loadTail.mockImplementation(async () => data([], 'missing'))
    await vi.advanceTimersByTimeAsync(1000)
    loadTail.mockRejectedValue(new Error('network'))
    await vi.advanceTimersByTimeAsync(1000)
    loadTail.mockImplementation(async () => data([], 'unreadable'))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(5)
    expect(wrapper.emitted('state')).toEqual([['ready'], ['ready'], ['missing'], ['unreadable']])
  })

  it('puts the slots beside the path and after the title, and adds nothing without them', async () => {
    // Arrange
    const firstChildren = () => [...wrapper.get('.viewer-header').element.children].slice(0, 3).map((item) => item.className)
    await render()
    expect(firstChildren()).toEqual(['viewer-title', 'log-path', 'toolbar'])
    wrapper.unmount()
    // Act
    await render({ embedded: true }, { 'path-extra': '<i class="extra" />', actions: '<button class="act" />' })
    // Assert
    expect(wrapper.get('h2').text()).toBe('Log viewer')
    expect(wrapper.get('.log-path').text()).toBe('/logs/access.log')
    expect(wrapper.get('.log-path').element.nextElementSibling).toBe(wrapper.get('.extra').element)
    expect(wrapper.get('.viewer-heading > :last-child').find('.act').exists()).toBe(true)
    expect(wrapper.findAll('.log-path, h2')).toHaveLength(2)
  })

  it('selection inside a table cell freezes the rows', async () => {
    // Arrange
    loadTail.mockResolvedValue(data([accessLine('/first'), accessLine('/second')]))
    await render()
    const pathCell = () => wrapper.findAll('[data-testid="log-row"]')[0].findAll('td')[3].get('span').element
    const node = pathCell().firstChild!
    const range = document.createRange()
    range.selectNodeContents(node)
    document.getSelection()!.addRange(range)
    // Act
    document.dispatchEvent(new Event('selectionchange'))
    loadTail.mockResolvedValue(data([accessLine('/second'), accessLine('/third'), accessLine('/fourth')]))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(pathCell().firstChild).toBe(node)
    expect(document.getSelection()!.toString()).toBe('/first')
    expect(wrapper.findAll('[data-testid="log-row"]')).toHaveLength(2)
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
  })

  it('count text still includes raw rows', async () => {
    const parsed = Array.from({ length: 10 }, (_, index) => errorLine(`message ${index}`))
    loadTail.mockResolvedValue(data([...parsed, 'a continuation line'], 'ready', 'error'))

    await render()

    expect(rawTexts()).toEqual(['a continuation line'])
    expect(wrapper.get('[data-testid="visible-range"]').text()).toBe(t('logStr.visibleRange', 11, 500))
  })

  describe('when the content changes its height', () => {
    let observers: { callback: ResizeObserverCallback; disconnect: ReturnType<typeof vi.fn> }[]
    async function narrowTo(width: number) {
      const entries = [{ contentRect: { width } }] as unknown as ResizeObserverEntry[]
      observers.forEach(({ callback }) => callback(entries, {} as ResizeObserver))
      await flushPromises()
    }
    async function renderAtTheEnd() {
      loadTail.mockResolvedValue(data([accessLine('/first')]))
      await render()
      const region = wrapper.get('[role="region"]').element
      // The cards of a narrow viewer are taller than the table measured first.
      Object.defineProperties(region, { scrollHeight: { value: 900 }, clientHeight: { value: 100 } })
      region.scrollTop = 200
      return region
    }

    beforeEach(() => {
      observers = []
      vi.stubGlobal('ResizeObserver', class {
        observe = vi.fn()
        disconnect = vi.fn()
        constructor(readonly callback: ResizeObserverCallback) { observers.push(this) }
      })
    })

    it('stays at the latest line while following', async () => {
      const region = await renderAtTheEnd()

      await narrowTo(360)

      expect(wrapper.find('[data-testid="log-cards"]').exists()).toBe(true)
      expect(region.scrollTop).toBe(900)
    })

    it.each(['Follow latest', 'Pause display'])('does not move the reader after %s is used', async (control) => {
      const region = await renderAtTheEnd()
      await button(control).trigger('click')

      await narrowTo(360)

      expect(wrapper.find('[data-testid="log-cards"]').exists()).toBe(true)
      expect(region.scrollTop).toBe(200)
    })

    it('stops observing when it is unmounted', async () => {
      await renderAtTheEnd()

      wrapper.unmount()

      expect(observers).toHaveLength(2)
      observers.forEach(({ disconnect }) => expect(disconnect).toHaveBeenCalledTimes(1))
    })
  })

  it.each([
    ['missing', () => Promise.resolve(data([], 'missing'))],
    ['unreadable', () => Promise.resolve(data([], 'unreadable'))],
    ['empty', () => Promise.resolve(data([]))],
    ['failed', () => Promise.reject(new Error('network'))],
    ['loading', () => new Promise(() => {})],
  ])('shows no table without lines: %s', async (_, answer) => {
    loadTail.mockImplementation(answer)

    await render()

    expect(wrapper.get('[role="region"]').find('table, pre').exists()).toBe(false)
  })
})

describe('log tail bootstrap', () => {
  const dictionary = { ok: true, status: 200, redirected: false, json: async () => ({
    success: true, obj: { lang: 'zh_TW', messages: { 'spaStr.loadFailed': '頁面資料載入失敗', 'spaStr.reload': '重新載入' } },
  }) }
  const failureText = (host: HTMLElement) =>
    Array.from(host.querySelectorAll('[data-load-failed] > *'), (item) => item.textContent)
  function addHost(): HTMLElement {
    const host = document.createElement('div')
    host.id = 'logTailApp'
    document.body.append(host)
    return host
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    document.getElementById('logTailApp')?.remove()
    window.history.replaceState(null, '', '/')
    Reflect.deleteProperty(window, '__spaBooted')
  })

  it('does nothing when its own root is absent', async () => {
    const loadPage = vi.fn()

    await mountLogTail(loadPage)

    expect(loadPage).not.toHaveBeenCalled()
  })

  it('shows the load failure block when the page import fails, independently of other SPA flags', async () => {
    // Arrange
    const host = addHost()
    window.history.replaceState(null, '', '/adminPage/log/tail?id=a%26b&protocol=http&remote=7&extra=x%3Dy')
    const url = window.location.href
    ;(window as Window & { __spaBooted?: boolean }).__spaBooted = true
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(dictionary))
    // Act
    await mountLogTail(() => Promise.reject(new Error('chunk failed')))
    // Assert
    expect(document.querySelectorAll('#logTailApp [data-load-failed]')).toHaveLength(1)
    expect(failureText(host)).toEqual(['頁面資料載入失敗', '重新載入'])
    expect(window.location.href).toBe(url)
  })

  it('dictionary failure shows the built-in English text', async () => {
    const host = addHost()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))

    await mountLogTail(async () => ({ default: defineComponent(() => () => h('main')) }))

    expect(failureText(host)).toEqual(['Failed to load the page.', 'Reload'])
    expect(host.children).toHaveLength(1)
  })

  it('leaves only one failure block when children fail while mounting', async () => {
    // Arrange
    const host = addHost()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(dictionary))
    const Broken = defineComponent({ setup() { throw new Error('boom') }, render: () => null })
    // Act
    await mountLogTail(async () => ({ default: defineComponent(() => () => h('main', [h('h1', 'title'), h(Broken), h(Broken)])) }))
    // Assert
    expect(host.children).toHaveLength(1)
    expect(failureText(host)).toEqual(['頁面資料載入失敗', '重新載入'])
  })

  it('only logs errors raised after the page is mounted', async () => {
    // Arrange
    const host = addHost()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(dictionary))
    const onClick = () => { throw new Error('late') }
    await mountLogTail(async () => ({ default: defineComponent(() => () => h('button', { class: 'late', onClick })) }))
    // Act
    host.querySelector<HTMLButtonElement>('.late')!.click()
    // Assert
    expect(console.error).toHaveBeenCalled()
    expect(host.querySelector('.late')).not.toBeNull()
    expect(host.querySelectorAll('[data-load-failed]')).toHaveLength(0)
  })

  it('lets the shared HTTP session redirect own authentication failures', async () => {
    const host = addHost()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(dictionary))

    await mountLogTail(() => Promise.reject(new SessionExpiredError()))

    expect(host.querySelectorAll('[data-load-failed]')).toHaveLength(0)
  })

  it('shows no failure when the dictionary request is redirected to login while the page import fails', async () => {
    // Arrange
    const host = addHost()
    const redirect = vi.fn()
    setRedirect(redirect)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ redirected: true, url: 'http://localhost/adminPage/login' }))
    // Act
    await mountLogTail(() => Promise.reject(new Error('chunk failed')))
    // Assert
    expect(redirect).toHaveBeenCalledWith('/adminPage/login')
    expect(host.querySelectorAll('[data-load-failed]')).toHaveLength(0)
  })
})
