import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { isShellPage, loadStylesheet, mountAdminShell, rollbackAdminShell, startAdminShell } from './bootstrap'
import { setMessages, t as sharedT } from '../shared/i18n'
import type { ShellBootstrap } from '../shared/shellBootstrap'
import { setShellMessages, t } from './i18n'
import type { ShellData } from './types'

vi.mock('./api', () => ({
  loadNginxInfo: vi.fn().mockResolvedValue({ version: '1.27', modules: [] }),
  loadGeoipBadges: vi.fn().mockResolvedValue([]),
}))

type ShellWindow = Window & { __adminShellBooted?: boolean; __spaBooted?: unknown }
const shellWindow = window as ShellWindow
const messages = { 'commonStr.mainNav': 'main navigation', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel' }
const HOME = { key: 'monitor', labelKey: 'menuStr.monitor', path: '/adminPage/monitor', icon: 'layui-icon-chart-screen', target: null, activePaths: [] as string[] }
const data: ShellData = {
  projectName: 'P', currentVersion: '1', brand: { hasLogo: false, logoUrl: null }, lang: 'en_US', messages,
  admin: { name: 'A', type: 0 }, node: { kind: 'local', label: 'Visible local' }, update: null, menu: { home: HOME, groups: [] },
}
const items = [{ key: 'basic', labelKey: 'menuStr.basic', path: '/adminPage/basic', icon: 'layui-icon-set', target: null, activePaths: [] }]
const boot = (): ShellBootstrap => ({ ...data, menu: { home: HOME, groups: [{ key: 'config', labelKey: 'menuStr.groupConfig', icon: 'layui-icon-set-fill', items }] } })

function page(options: { menu?: boolean; root?: boolean } = {}): void {
  const { menu = true, root = true } = options
  document.body.innerHTML = `
    <div class="layui-layout layui-layout-admin">
      <div class="layui-header"><button type="button" onclick="changeLang()">legacy language</button></div>
      <div style="height:0;width:0;overflow:hidden"><div id="changeLangDiv" style="display:none"><input id="lang" value="en_US"></div></div>
      ${root ? '<div id="adminShellApp" hidden data-css="/js/spa/adminShell.css"></div>' : ''}
      ${menu ? `<div class="layui-side"><nav aria-label="main navigation"><ul>
        <li class="layui-nav-item" data-shell-group><a href="javascript:;"><span id="localType"></span></a>
          <dl><dd><a href="/adminPage/basic">Basic</a></dd></dl></li>
      </ul></nav></div>` : ''}
      <div class="layui-body"><div id="app"><input id="unsaved" value="initial"></div></div>
    </div>`
}

const legacyHeader = () => document.querySelector<HTMLElement>('.layui-header')!
const legacyMenu = () => document.querySelector<HTMLElement>('.layui-side')!
const visible = (element: HTMLElement) => !element.hidden && !element.hasAttribute('inert')
const deps = () => ({ fetchBootstrap: vi.fn().mockResolvedValue(boot()), loadStylesheet: vi.fn().mockResolvedValue(undefined) })

beforeEach(() => {
  setShellMessages(messages)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.history.replaceState(null, '', '/adminPage/basic?tab=1')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  shellWindow.__spaBooted = 'page-owned'
})

afterEach(() => {
  rollbackAdminShell()
  vi.restoreAllMocks()
  document.head.querySelectorAll('link[data-admin-shell-css]').forEach(link => link.remove())
  delete shellWindow.__spaBooted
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
    expect(visible(legacyHeader())).toBe(false)
    expect(visible(legacyMenu())).toBe(false)
    // base.js and select_lang.js keep working after the legacy shell is hidden
    expect(document.querySelectorAll('#localType')).toHaveLength(1)
    expect(legacyMenu().contains(document.getElementById('localType'))).toBe(true)
    expect(document.getElementById('changeLangDiv')!.closest('[hidden], [inert]')).toBeNull()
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
      document.getElementById('localType')!.textContent = 'legacy <b>value</b>'
      await new Promise(resolve => setTimeout(resolve, 0))
      const shellText = document.getElementById('adminShellApp')!.textContent
      expect(shellText).toContain('Visible local')
      expect(shellText).not.toContain('legacy')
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
    ['rolls back when bootstrap rejects', (d: ReturnType<typeof deps>) => d.fetchBootstrap.mockRejectedValue(new Error('bootstrap'))],
    ['rolls back when the stylesheet fails to load', (d: ReturnType<typeof deps>) => d.loadStylesheet.mockRejectedValue(new Error('css'))],
  ])('%s', async (_name, breakIt) => {
    page()
    const d = deps()
    breakIt(d)

    await expect(startAdminShell(d)).resolves.toBe(false)

    expect(visible(legacyHeader())).toBe(true)
    expect(visible(legacyMenu())).toBe(true)
    expect(document.body.dataset.adminShell).toBeUndefined()
    expect(shellWindow.__adminShellBooted).toBeUndefined()
    expect(document.getElementById('adminShellApp')!.hidden).toBe(true)
    expect(shellWindow.__spaBooted).toBe('page-owned')
    expect(window.location.pathname + window.location.search).toBe('/adminPage/basic?tab=1')
  })

  it.each([['legacy menu', { menu: false }], ['container', { root: false }]] as const)('rolls back when the %s is missing', async (_name, options) => {
    page(options)
    const d = deps()
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(d.fetchBootstrap).not.toHaveBeenCalled()
    expect(visible(legacyHeader())).toBe(true)
    expect(document.body.dataset.adminShell).toBeUndefined()
  })

  it('rolls back on render failure', async () => {
    page()
    const pageApp = document.getElementById('app')
    const Broken = defineComponent({ setup() { throw new Error('render') } })
    const root = document.getElementById('adminShellApp')!

    await expect(mountAdminShell(root, data, Broken)).rejects.toThrow('render')
    rollbackAdminShell()

    expect(root.childElementCount).toBe(0)
    expect(root.hidden).toBe(true)
    expect(visible(legacyHeader())).toBe(true)
    expect(document.body.dataset.adminShell).toBeUndefined()
    expect(document.body.style.getPropertyValue('--admin-shell-left')).toBe('')
    expect(document.getElementById('app')).toBe(pageApp)
    expect(shellWindow.__spaBooted).toBe('page-owned')
  })

  it('keeps errors after activation inside the shell and supports repeated rollback', async () => {
    page()
    const Late = defineComponent({ setup: () => () => h('button', { id: 'late', onClick: () => { throw new Error('late') } }) })
    const root = document.getElementById('adminShellApp')!
    await mountAdminShell(root, data, Late)
    document.getElementById('late')!.click()
    expect(document.body.dataset.adminShell).toBe('active')

    rollbackAdminShell()
    rollbackAdminShell()
    expect(visible(legacyHeader())).toBe(true)
    expect(visible(legacyMenu())).toBe(true)
    expect(shellWindow.__adminShellBooted).toBeUndefined()
  })

  it('does not restore legacy elements that were hidden by the page itself', async () => {
    page()
    legacyMenu().hidden = true
    await startAdminShell(deps())
    rollbackAdminShell()
    expect(legacyMenu().hidden).toBe(true)
    expect(legacyHeader().hidden).toBe(false)
  })

  it.each([
    ['no groups', []],
    ['only empty groups', [{ key: 'config', labelKey: 'menuStr.groupConfig', icon: '', items: [] }, { key: 'system', labelKey: 'x', icon: '', items: [] }]],
  ])('rolls back when menu has no items: %s', async (_name, groups) => {
    page()
    const d = deps()
    d.fetchBootstrap.mockResolvedValue({ ...boot(), menu: { home: HOME, groups } })
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(visible(legacyMenu())).toBe(true)
    expect(document.body.dataset.adminShell).toBeUndefined()
  })

  it('rolls back without loading a cross-origin stylesheet', async () => {
    page()
    document.getElementById('adminShellApp')!.dataset.css = '//elsewhere.example/js/spa/adminShell.css'
    const d = deps()
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(d.loadStylesheet).not.toHaveBeenCalled()
    expect(visible(legacyHeader())).toBe(true)
  })

  it('lets the legacy header load its Nginx data after a rollback', async () => {
    page()
    const legacy = vi.fn()
    ;(window as ShellWindow & { loadLegacyNginxInfo?: () => void }).loadLegacyNginxInfo = legacy
    try {
      const d = deps()
      d.fetchBootstrap.mockRejectedValue(new Error('bootstrap'))
      await startAdminShell(d)
      expect(legacy).toHaveBeenCalledTimes(1)
    } finally {
      delete (window as ShellWindow & { loadLegacyNginxInfo?: () => void }).loadLegacyNginxInfo
    }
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
    const legacy = vi.fn()
    ;(window as ShellWindow & { loadLegacyNginxInfo?: () => void }).loadLegacyNginxInfo = legacy
    try {
      await expect(startAdminShell(d)).resolves.toBe(false)
      expect(d.fetchBootstrap).not.toHaveBeenCalled()
      expect(visible(legacyHeader())).toBe(true)
      expect(legacy).toHaveBeenCalledTimes(1)
      expect((window as ShellWindow & { __adminShellPending?: boolean }).__adminShellPending).toBe(false)
    } finally {
      delete (window as ShellWindow & { __adminShellPending?: boolean }).__adminShellPending
      delete (window as ShellWindow & { loadLegacyNginxInfo?: () => void }).loadLegacyNginxInfo
    }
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
      legacyMenuVisible: visible(legacyMenu()),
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
      expect(layouts).toEqual([{ shell: 'active', rootHidden: false, left: '200px', right: '300px', legacyMenuVisible: false }])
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
    ['legacy menu is missing', () => page({ menu: false })],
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
      rollbackAdminShell()
      expect(layouts).toHaveLength(0)
    })
  })

  it('rollback after activation dispatches nothing more', async () => {
    page()
    await countResize(async layouts => {
      await expect(startAdminShell(deps())).resolves.toBe(true)
      rollbackAdminShell()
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
