import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { isShellPage, loadStylesheet, mountAdminShell, rollbackAdminShell, startAdminShell } from './bootstrap'
import { setMessages } from '../shared/i18n'
import type { ShellBootData } from './types'

vi.mock('./api', () => ({
  loadNginxInfo: vi.fn().mockResolvedValue({ version: '1.27', modules: [] }),
  loadLocalType: vi.fn().mockResolvedValue('Visible local'),
}))

type ShellWindow = Window & { __adminShellBooted?: boolean; __spaBooted?: unknown }
const shellWindow = window as ShellWindow
const messages = { 'commonStr.mainNav': 'main navigation', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel' }
const data: ShellBootData = { ctx: '', projectName: 'P', currentVersion: '1', lang: 'en_US', adminName: 'A', geoip: [], groups: [] }

function page(options: { seed?: boolean; root?: boolean } = {}): void {
  const { seed = true, root = true } = options
  document.body.innerHTML = `
    <div class="layui-layout layui-layout-admin">
      <div class="layui-header"><button type="button" onclick="changeLang()">legacy language</button></div>
      <div style="height:0;width:0;overflow:hidden"><div id="changeLangDiv" style="display:none"><input id="lang" value="en_US"></div></div>
      ${seed ? '<div id="adminShellSeed" hidden data-ctx="" data-project-name="P" data-current-version="1" data-lang="en_US" data-admin-name="A"></div>' : ''}
      ${root ? '<div id="adminShellApp" hidden data-css="/js/spa/adminShell.css"></div>' : ''}
      <div class="layui-side"><nav aria-label="main navigation"><ul>
        <li class="layui-nav-item" data-shell-group><a href="javascript:;"><span id="localType"></span></a>
          <dl><dd><a href="/adminPage/basic">Basic</a></dd></dl></li>
      </ul></nav></div>
      <div class="layui-body"><div id="app"><input id="unsaved" value="initial"></div></div>
    </div>`
}

const legacyHeader = () => document.querySelector<HTMLElement>('.layui-header')!
const legacyMenu = () => document.querySelector<HTMLElement>('.layui-side')!
const visible = (element: HTMLElement) => !element.hidden && !element.hasAttribute('inert')
const deps = () => ({ loadMessages: vi.fn().mockResolvedValue('en_US'), loadStylesheet: vi.fn().mockResolvedValue(undefined) })

beforeEach(() => {
  setMessages(messages)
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
  it('activates only after a successful mount and leaves legacy hooks reachable', async () => {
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

  it('keeps the visible local type owned by Vue when legacy jQuery writes #localType', async () => {
    page()
    await startAdminShell(deps())
    await new Promise(resolve => setTimeout(resolve, 0))
    document.getElementById('localType')!.textContent = 'legacy <b>value</b>'
    await new Promise(resolve => setTimeout(resolve, 0))
    const shellText = document.getElementById('adminShellApp')!.textContent
    expect(shellText).toContain('Visible local')
    expect(shellText).not.toContain('legacy')
  })

  it.each([
    ['dictionary', (d: ReturnType<typeof deps>) => d.loadMessages.mockRejectedValue(new Error('i18n'))],
    ['stylesheet', (d: ReturnType<typeof deps>) => d.loadStylesheet.mockRejectedValue(new Error('css'))],
  ])('rolls back when the %s fails to load', async (_name, breakIt) => {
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

  it.each([['seed', { seed: false }], ['container', { root: false }]] as const)('rolls back when the %s is missing', async (_name, options) => {
    page(options)
    const d = deps()
    await expect(startAdminShell(d)).resolves.toBe(false)
    expect(d.loadMessages).not.toHaveBeenCalled()
    expect(visible(legacyHeader())).toBe(true)
    expect(document.body.dataset.adminShell).toBeUndefined()
  })

  it('rolls back a render failure without touching the page application', async () => {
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

  it('rolls back when the legacy menu yields no usable navigation links', async () => {
    page()
    document.querySelectorAll('.layui-side a[href^="/"]').forEach(anchor => anchor.setAttribute('href', 'https://elsewhere.example/adminPage/basic'))
    await expect(startAdminShell(deps())).resolves.toBe(false)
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
      d.loadMessages.mockRejectedValue(new Error('i18n'))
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
    expect(d.loadMessages).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('#adminShellApp nav')).toHaveLength(1)
  })

  it('skips the login family and leaves the page untouched', async () => {
    page()
    window.history.replaceState(null, '', '/adminPage/login/noServer')
    const d = deps()
    const legacy = vi.fn()
    ;(window as ShellWindow & { loadLegacyNginxInfo?: () => void }).loadLegacyNginxInfo = legacy
    try {
      await expect(startAdminShell(d)).resolves.toBe(false)
      expect(d.loadMessages).not.toHaveBeenCalled()
      expect(visible(legacyHeader())).toBe(true)
      expect(legacy).toHaveBeenCalledTimes(1)
      expect((window as ShellWindow & { __adminShellPending?: boolean }).__adminShellPending).toBe(false)
    } finally {
      delete (window as ShellWindow & { __adminShellPending?: boolean }).__adminShellPending
      delete (window as ShellWindow & { loadLegacyNginxInfo?: () => void }).loadLegacyNginxInfo
    }
  })

  it('limits the shell to admin pages outside the login family', () => {
    expect(isShellPage('/adminPage/basic', '')).toBe(true)
    expect(isShellPage('/nginx/adminPage/server', '/nginx')).toBe(true)
    expect(isShellPage('/adminPage/login', '')).toBe(false)
    expect(isShellPage('/adminPage/login/noServer', '')).toBe(false)
    expect(isShellPage('/nginx/adminPage/login/', '/nginx')).toBe(false)
    expect(isShellPage('/adminPage/loginLog', '')).toBe(true)
    expect(isShellPage('/doc/api.html', '')).toBe(false)
    expect(isShellPage('/adminPage/server', '//localhost:18080')).toBe(true)
    expect(isShellPage('/adminPage/login/noServer', '//localhost:18080')).toBe(false)
    expect(isShellPage('/nginx/adminPage/login', '//localhost:18080/nginx')).toBe(false)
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
