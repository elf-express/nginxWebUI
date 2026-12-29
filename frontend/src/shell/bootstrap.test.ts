import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { isShellPage, loadStylesheet, mountAdminShell, resetAdminShell, showShellFailure, startAdminShell } from './bootstrap'
import { SessionExpiredError } from '../shared/http'
import { setMessages, t as sharedT } from '../shared/i18n'
import type { ShellBootstrap } from '../shared/shellBootstrap'
import { setShellMessages, t } from './i18n'
import type { ShellData } from './types'

vi.mock('./api', () => ({
  loadNginxInfo: vi.fn().mockResolvedValue({ version: '1.27', modules: [] }),
  loadGeoipBadges: vi.fn().mockResolvedValue([]),
}))

type ShellWindow = Window & { __adminShellBooted?: boolean; __spaBooted?: unknown; spaStr?: Record<string, string> }
const shellWindow = window as ShellWindow
const messages = {
  'commonStr.mainNav': 'main navigation', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel',
  'shellStr.shellLoadFailed': 'Shell sentence from the dictionary',
}
const PAGE_RELOAD = 'Reload from the page dictionary'
const BUILT_IN = ['Failed to load the menu and header.', 'Reload'] as const
const TRANSLATED = [messages['shellStr.shellLoadFailed'], PAGE_RELOAD] as const
const HOME = { key: 'monitor', labelKey: 'menuStr.monitor', path: '/adminPage/monitor', icon: 'layui-icon-chart-screen', target: null, activePaths: [] as string[] }
const data: ShellData = {
  projectName: 'P', currentVersion: '1', brand: { hasLogo: false, logoUrl: null }, lang: 'en_US', messages,
  admin: { name: 'A', type: 0 }, node: { kind: 'local', label: 'Visible local' }, update: null, menu: { home: HOME, groups: [] },
}
const items = [{ key: 'basic', labelKey: 'menuStr.basic', path: '/adminPage/basic', icon: 'layui-icon-set', target: null, activePaths: [] }]
const boot = (): ShellBootstrap => ({ ...data, menu: { home: HOME, groups: [{ key: 'config', labelKey: 'menuStr.groupConfig', icon: 'layui-icon-set-fill', items }] } })

function page(options: { root?: boolean } = {}): void {
  const { root = true } = options
  document.body.innerHTML = `
    ${root ? '<div id="adminShellApp" hidden data-css="/js/spa/adminShell.css"></div>' : ''}
    <div class="page-shell-body"><div id="app"><input id="unsaved" value="initial"></div></div>`
}

/** 外框的位置只有一組訊息與按鈕，外框沒有啟用，頁面內容與網址都沒動 */
function expectFailure([message, reload]: readonly [string, string]): void {
  const root = document.getElementById('adminShellApp')!
  expect(root.hidden).toBe(false)
  expect(root.dataset.shellFailed).toBeDefined()
  expect(root.querySelectorAll('[data-load-failed][role="alert"]')).toHaveLength(1)
  expect(root.querySelectorAll('button')).toHaveLength(1)
  expect(root.querySelector('[data-load-failed] p')!.textContent).toBe(message)
  expect(root.querySelector('button')!.textContent).toBe(reload)
  expect(document.body.dataset.adminShell).toBeUndefined()
  expect(shellWindow.__adminShellBooted).toBeUndefined()
  expect((document.getElementById('unsaved') as HTMLInputElement).value).toBe('initial')
  expect(shellWindow.__spaBooted).toBe('page-owned')
  expect(window.location.pathname + window.location.search).toBe('/adminPage/basic?tab=1')
}

const deps = () => ({ fetchBootstrap: vi.fn().mockResolvedValue(boot()), loadStylesheet: vi.fn().mockResolvedValue(undefined) })

beforeEach(() => {
  setShellMessages(messages)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.history.replaceState(null, '', '/adminPage/basic?tab=1')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  shellWindow.__spaBooted = 'page-owned'
  shellWindow.spaStr = { reload: PAGE_RELOAD }
})

afterEach(() => {
  resetAdminShell()
  vi.restoreAllMocks()
  document.head.querySelectorAll('link[data-admin-shell-css]').forEach(link => link.remove())
  delete shellWindow.__spaBooted
  delete shellWindow.spaStr
  delete shellWindow.__adminShellBooted
})

describe('admin shell bootstrap', () => {
  it('activates after a successful bootstrap and mount', async () => {
    page()
    const pageApp = document.getElementById('app')
    ;(document.getElementById('unsaved') as HTMLInputElement).value = 'unsaved'
    const d = deps()

    await expect(startAdminShell(d)).resolves.toBe(true)

    expect(d.loadStylesheet).toHaveBeenCalledWith('/js/spa/adminShell.css')
    expect(document.body.dataset.adminShell).toBe('active')
    expect(shellWindow.__adminShellBooted).toBe(true)
    expect(document.getElementById('adminShellApp')!.hidden).toBe(false)
    expect(document.querySelector('#adminShellApp [aria-label="main navigation"]')).not.toBeNull()
    expect(document.getElementById('app')).toBe(pageApp)
    expect((document.getElementById('unsaved') as HTMLInputElement).value).toBe('unsaved')
    expect(shellWindow.__spaBooted).toBe('page-owned')
    expect(window.location.pathname + window.location.search).toBe('/adminPage/basic?tab=1')
  })

  it('does not request getLocalType', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('unexpected request'))
    vi.stubGlobal('fetch', fetcher)
    try {
      page()
      await startAdminShell(deps())
      await new Promise(resolve => setTimeout(resolve, 0))
      const shellText = document.getElementById('adminShellApp')!.textContent
      expect(shellText).toContain('Visible local')
      expect(fetcher.mock.calls.map(call => call[0])).not.toContain('/adminPage/login/getLocalType')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('sets shell messages and never touches shared i18n', async () => {
    page()
    setMessages({ 'commonStr.mainNav': 'page dictionary' })
    const d = deps()
    d.fetchBootstrap.mockResolvedValue({ ...boot(), messages: { ...messages, 'commonStr.mainNav': 'shell dictionary' } })
    await startAdminShell(d)
    expect(t('commonStr.mainNav')).toBe('shell dictionary')
    expect(sharedT('commonStr.mainNav')).toBe('page dictionary')
    expect(document.querySelector('#adminShellApp nav')!.getAttribute('aria-label')).toBe('shell dictionary')
  })

  it('mounts with an unsafe update dropped', async () => {
    page()
    const d = deps()
    d.fetchBootstrap.mockResolvedValue({ ...boot(), update: { version: '9', url: 'javascript:alert(1)' } })
    await expect(startAdminShell(d)).resolves.toBe(true)
    expect(document.querySelector('a[data-shell-update-link]')).toBeNull()
  })

  it.each([
    ['bootstrap rejects', BUILT_IN, (d: ReturnType<typeof deps>) => { d.fetchBootstrap.mockRejectedValue(new Error('bootstrap')) }],
    // 樣式先失敗、字典晚一點才到：仍要等到字典再決定文字
    ['the stylesheet fails to load', TRANSLATED, (d: ReturnType<typeof deps>) => {
      d.loadStylesheet.mockRejectedValue(new Error('css'))
      d.fetchBootstrap.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(boot()), 20)))
    }],
  ] as const)('shows the failure message when %s', async (_name, text, breakIt) => {
    page()
    const d = deps()
    breakIt(d)

    await expect(startAdminShell(d)).resolves.toBe(false)

    expectFailure(text)
  })

  it.each([
    ['bootstrap is redirected to login', (d: ReturnType<typeof deps>) => {
      d.fetchBootstrap.mockRejectedValue(new SessionExpiredError('/adminPage/login'))
    }],
    ['the stylesheet also fails', (d: ReturnType<typeof deps>) => {
      d.fetchBootstrap.mockRejectedValue(new SessionExpiredError('/adminPage/login'))
      d.loadStylesheet.mockRejectedValue(new Error('css'))
    }],
  ] as const)('stays hidden and silent when the session expired: %s', async (_name, breakIt) => {
    page()
    const d = deps()
    breakIt(d)
    const onResize = vi.fn()
    window.addEventListener('resize', onResize)
    try {
      await expect(startAdminShell(d)).resolves.toBe(false)
      const root = document.getElementById('adminShellApp')!
      expect(root.hidden).toBe(true)
      expect(root.dataset.shellFailed).toBeUndefined()
      expect(document.querySelectorAll('[data-load-failed]')).toHaveLength(0)
      expect(document.body.dataset.adminShell).toBeUndefined()
      expect(shellWindow.__adminShellBooted).toBeUndefined()
      expect(console.error).toHaveBeenCalledTimes(0)
      expect(onResize).toHaveBeenCalledTimes(0)
      expect((document.getElementById('unsaved') as HTMLInputElement).value).toBe('initial')
    } finally {
      window.removeEventListener('resize', onResize)
    }
  })

  it('returns false without a container', async () => {
    page({ root: false })
    const d = deps()
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(d.fetchBootstrap).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[data-load-failed]')).toHaveLength(0)
    expect(document.body.dataset.adminShell).toBeUndefined()
  })

  it('shows the failure message on render failure', async () => {
    page()
    const pageApp = document.getElementById('app')
    const d = deps()
    d.fetchBootstrap.mockResolvedValue({ ...boot(), brand: null as never })

    await expect(startAdminShell(d)).resolves.toBe(false)

    expectFailure(TRANSLATED)
    expect(document.getElementById('adminShellApp')!.childElementCount).toBe(1)
    expect(document.body.style.getPropertyValue('--admin-shell-left')).toBe('')
    expect(document.getElementById('app')).toBe(pageApp)
  })

  it('keeps errors after activation inside the shell and supports repeated reset', async () => {
    page()
    const Late = defineComponent({ setup: () => () => h('button', { id: 'late', onClick: () => { throw new Error('late') } }) })
    const root = document.getElementById('adminShellApp')!
    await mountAdminShell(root, data, Late)
    document.getElementById('late')!.click()
    expect(document.body.dataset.adminShell).toBe('active')

    resetAdminShell()
    resetAdminShell()
    expect(shellWindow.__adminShellBooted).toBeUndefined()
  })

  it('clears an active shell before showing the failure', async () => {
    page()
    await startAdminShell(deps())
    showShellFailure(document.getElementById('adminShellApp')!, messages)

    expectFailure(TRANSLATED)
    for (const name of ['--admin-shell-top', '--admin-shell-left', '--admin-shell-right']) {
      expect(document.body.style.getPropertyValue(name), name).toBe('')
    }
  })

  it('uses the built-in button text when the page dictionary has none', () => {
    page()
    delete shellWindow.spaStr
    showShellFailure(document.getElementById('adminShellApp')!, messages)
    expectFailure([messages['shellStr.shellLoadFailed'], 'Reload'])
  })

  it.each([
    ['no groups', []],
    ['only empty groups', [{ key: 'config', labelKey: 'menuStr.groupConfig', icon: '', items: [] }, { key: 'system', labelKey: 'x', icon: '', items: [] }]],
  ])('shows the failure message when menu has no items: %s', async (_name, groups) => {
    page()
    const d = deps()
    d.fetchBootstrap.mockResolvedValue({ ...boot(), menu: { home: HOME, groups } })
    await expect(startAdminShell(d)).resolves.toBe(false)
    expectFailure(TRANSLATED)
  })

  it('shows the failure message without loading a cross-origin stylesheet', async () => {
    page()
    document.getElementById('adminShellApp')!.dataset.css = '//elsewhere.example/js/spa/adminShell.css'
    const d = deps()
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(d.loadStylesheet).not.toHaveBeenCalled()
    expectFailure(TRANSLATED)
  })

  it('ignores a second direct mount while a shell is active', async () => {
    page()
    const root = document.getElementById('adminShellApp')!
    await mountAdminShell(root, data)
    const first = root.firstElementChild
    await mountAdminShell(root, data)
    expect(root.firstElementChild).toBe(first)
    expect(root.querySelectorAll('nav')).toHaveLength(1)
  })

  it('mounts once even when started twice', async () => {
    page()
    const d = deps()
    await startAdminShell(d)
    await expect(startAdminShell(d)).resolves.toBe(true)
    expect(d.fetchBootstrap).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('#adminShellApp nav')).toHaveLength(1)
  })

  it('skips the login family', async () => {
    page()
    window.history.replaceState(null, '', '/adminPage/login/noServer')
    const d = deps()
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(d.fetchBootstrap).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[data-load-failed]')).toHaveLength(0)
  })

  it('limits the shell to admin pages outside the login family', () => {
    for (const path of ['/adminPage/basic', '/adminPage/server', '/adminPage/loginLog']) expect(isShellPage(path), path).toBe(true)
    for (const path of ['/adminPage/login', '/adminPage/login/', '/adminPage/login/noServer', '/doc/api.html']) expect(isShellPage(path), path).toBe(false)
  })
})

describe('resize after activation', () => {
  /** 記錄 window 的 resize 次數，與收到當下的版面狀態 */
  async function countResize(body: (layouts: unknown[]) => Promise<void>): Promise<void> {
    const layouts: unknown[] = []
    const listener = () => layouts.push({
      shell: document.body.dataset.adminShell,
      rootHidden: document.getElementById('adminShellApp')!.hidden,
      left: document.body.style.getPropertyValue('--admin-shell-left'),
      right: document.body.style.getPropertyValue('--admin-shell-right'),
    })
    window.addEventListener('resize', listener)
    try {
      await body(layouts)
    } finally {
      window.removeEventListener('resize', listener)
    }
  }

  it('activation dispatches one resize after layout applies', async () => {
    page()
    await countResize(async layouts => {
      await expect(startAdminShell(deps())).resolves.toBe(true)
      expect(layouts).toEqual([{ shell: 'active', rootHidden: false, left: '200px', right: '300px' }])
    })
  })

  it('repeated start and mount dispatch nothing more', async () => {
    page()
    await countResize(async layouts => {
      await startAdminShell(deps())
      await expect(startAdminShell(deps())).resolves.toBe(true)
      await mountAdminShell(document.getElementById('adminShellApp')!, data)
      expect(layouts).toHaveLength(1)
    })
  })

  it.each([
    ['bootstrap rejects', (d: ReturnType<typeof deps>) => { page(); d.fetchBootstrap.mockRejectedValue(new Error('bootstrap')) }],
    ['stylesheet rejects', (d: ReturnType<typeof deps>) => { page(); d.loadStylesheet.mockRejectedValue(new Error('css')) }],
    ['menu has no items', (d: ReturnType<typeof deps>) => { page(); d.fetchBootstrap.mockResolvedValue({ ...boot(), menu: { home: HOME, groups: [] } }) }],
    ['login family', () => { page(); window.history.replaceState(null, '', '/adminPage/login/noServer') }],
  ])('no resize when the shell does not start: %s', async (_name, prepare) => {
    const d = deps()
    prepare(d)
    await countResize(async layouts => {
      await expect(startAdminShell(d)).resolves.toBe(false)
      expect(layouts).toHaveLength(0)
    })
  })

  it('no resize on render failure', async () => {
    page()
    const Broken = defineComponent({ setup() { throw new Error('render') } })
    await countResize(async layouts => {
      await expect(mountAdminShell(document.getElementById('adminShellApp')!, data, Broken)).rejects.toThrow('render')
      expect(layouts).toHaveLength(0)
    })
  })

  it('reset after activation dispatches nothing more', async () => {
    page()
    await countResize(async layouts => {
      await expect(startAdminShell(deps())).resolves.toBe(true)
      resetAdminShell()
      expect(layouts).toHaveLength(1)
    })
  })
})

describe('loadStylesheet', () => {
  it('resolves when the stylesheet loads and reuses an existing link', async () => {
    const first = loadStylesheet('/js/spa/adminShell.css?v=1')
    const link = document.head.querySelector<HTMLLinkElement>('link[data-admin-shell-css]')!
    expect(link.getAttribute('href')).toBe('/js/spa/adminShell.css?v=1')
    link.dispatchEvent(new Event('load'))
    await expect(first).resolves.toBeUndefined()
    await expect(loadStylesheet('/js/spa/adminShell.css?v=1')).resolves.toBeUndefined()
    expect(document.head.querySelectorAll('link[data-admin-shell-css]')).toHaveLength(1)
  })

  it('rejects and removes the link when the stylesheet fails', async () => {
    const pending = loadStylesheet('/missing.css')
    document.head.querySelector('link[data-admin-shell-css]')!.dispatchEvent(new Event('error'))
    await expect(pending).rejects.toThrow('/missing.css')
    expect(document.head.querySelector('link[data-admin-shell-css]')).toBeNull()
  })
})
