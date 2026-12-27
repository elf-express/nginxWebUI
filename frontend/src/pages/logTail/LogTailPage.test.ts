import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { setMessages } from '../../shared/i18n'
import LogTailPage from './LogTailPage.vue'
import { mountLogTail } from './main'
import { ApiError, SessionExpiredError, setRedirect } from '../../shared/http'

const { loadTail } = vi.hoisted(() => ({ loadTail: vi.fn() }))
vi.mock('./api', () => ({ loadTail }))

let wrapper: VueWrapper
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const lines = ['  <script>bad()</script>', '\tend']
const data = (value = lines, state = 'ready') => ({ state, path: '/logs/access.log', lines: value, limit: 500 })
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
async function render() {
  wrapper = mount(LogTailPage, { props: { id: 'saved-id' }, attachTo: document.body })
  await flushPromises()
}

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
    expect(wrapper.get('pre').element.textContent).toBe('  <script>bad()</script>\n\tend')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.get('[role="region"]').attributes('aria-label')).toBe('Log content')
    expect(loadTail).toHaveBeenCalledWith('saved-id', expect.any(String), expect.any(AbortSignal))
  })

  it('whitespaceAndWrap: preserves whitespace and toggles wrapping', async () => {
    await render()

    await wrapper.get('[role="switch"]').trigger('click')

    expect(wrapper.get('pre').classes()).toContain('wrap-lines')
    expect(wrapper.get('pre').element.textContent).toBe(lines.join('\n'))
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
    expect(wrapper.get('pre').element.textContent).toBe(lines.join('\n'))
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
    const node = wrapper.get('code').element.firstChild
    // Act
    await region.trigger('scroll')
    loadTail.mockResolvedValue(data(['new background lines']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(wrapper.get('code').element.firstChild).toBe(node)
    expect(wrapper.get('pre').element.textContent).toBe(lines.join('\n'))
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
  })

  it('keeps an active selection and its text node stable through background polling', async () => {
    // Arrange
    await render()
    const node = wrapper.get('code').element.firstChild!
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, 5)
    document.getSelection()!.addRange(range)
    // Act
    document.dispatchEvent(new Event('selectionchange'))
    loadTail.mockResolvedValue(data(['latest']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(wrapper.get('code').element.firstChild).toBe(node)
    expect(document.getSelection()!.toString()).toBe(lines.join('\n').slice(0, 5))
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
  })

  it('toggles following off without stopping polling or replacing text nodes, then publishes latest when enabled', async () => {
    // Arrange
    await render()
    const node = wrapper.get('code').element.firstChild
    expect(button('Follow latest').attributes('aria-pressed')).toBe('true')
    // Act
    await button('Follow latest').trigger('click')
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
    loadTail.mockResolvedValue(data(['latest background snapshot']))
    await vi.advanceTimersByTimeAsync(1000)
    // Assert
    expect(loadTail).toHaveBeenCalledTimes(2)
    expect(wrapper.get('pre').element.textContent).toBe(lines.join('\n'))
    expect(wrapper.get('code').element.firstChild).toBe(node)
    await button('Follow latest').trigger('click')
    expect(button('Follow latest').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('pre').element.textContent).toBe('latest background snapshot')
  })

  it('does not clear a viewer selection when explicitly disabling following', async () => {
    // Arrange
    await render()
    const range = document.createRange()
    range.selectNodeContents(wrapper.get('code').element)
    document.getSelection()!.addRange(range)
    // Act
    await button('Follow latest').trigger('click')
    // Assert
    expect(button('Follow latest').attributes('aria-pressed')).toBe('false')
    expect(document.getSelection()!.toString()).toBe(lines.join('\n'))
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
    expect(wrapper.get('pre').element.textContent).toBe(lines.join('\n'))
    await button('Resume display').trigger('click')
    await nextTick()
    expect(wrapper.get('pre').element.textContent).toBe('latest')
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
    expect(wrapper.get('pre').element.textContent).toBe(lines.join('\n'))
    // Act
    loadTail.mockResolvedValue(data(['recovered']))
    await button('Retry').trigger('click')
    await flushPromises()
    // Assert
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('pre').element.textContent).toBe('recovered')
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
    expect(wrapper.get('pre').element.textContent).toBe('latest')
    expect(button('Follow latest').attributes('aria-pressed')).toBe('true')
  })

  it('explicit follow clears an active viewer selection before replacing its text', async () => {
    // Arrange
    await render()
    const range = document.createRange()
    range.selectNodeContents(wrapper.get('code').element)
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    loadTail.mockResolvedValue(data(['latest']))
    await vi.advanceTimersByTimeAsync(1000)
    // Act
    await button('Follow latest').trigger('click')
    // Assert
    expect(document.getSelection()!.isCollapsed).toBe(true)
    expect(wrapper.get('pre').element.textContent).toBe('latest')
  })

  it('disables copying while loading and exposes the loading state', async () => {
    loadTail.mockReturnValue(new Promise(() => {}))
    await render()

    expect(button('Copy visible lines').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role="region"]').attributes('aria-busy')).toBe('true')
    expect(wrapper.text()).toContain('Loading log')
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
