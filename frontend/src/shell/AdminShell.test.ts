import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import AdminShell from './AdminShell.vue'
import ShellMenu from './ShellMenu.vue'
import { setShellMessages } from './i18n'
import type { ShellData } from './types'
import { loadGeoipBadges, loadNginxInfo } from './api'
import { loadAiStatus, requestFix } from './ai/api'
import { FIX_EVENT } from './ai/bridge'
import { resetAiFix } from './ai/store'

vi.mock('./api', () => ({ loadNginxInfo: vi.fn().mockResolvedValue({ version: '1', modules: [] }), loadGeoipBadges: vi.fn().mockResolvedValue([]) }))
vi.mock('./ai/api', () => ({ loadAiStatus: vi.fn().mockResolvedValue({ configured: false }), requestFix: vi.fn().mockResolvedValue({ status: 'passed' }), applyFixToSource: vi.fn() }))
const entry = (key: string, path: string) => ({ key, labelKey: `menuStr.${key}`, path, icon: 'layui-icon-set', target: null, activePaths: [] })
const data: ShellData = {
  projectName: 'Test', currentVersion: '1', brand: { hasLogo: false, logoUrl: null }, lang: 'en_US', messages: {},
  admin: { name: 'Admin', type: 0 }, node: { kind: 'local', label: 'Local' }, update: null, menu: { home: entry('monitor', '/adminPage/monitor'), groups: [] },
}
const menu: ShellData['menu'] = {
  home: entry('monitor', '/adminPage/monitor'),
  groups: [
    { key: 'g', labelKey: 'menuStr.groupConfig', icon: 'layui-icon-set-fill', items: [entry('home', '/home')] },
    { key: 'system', labelKey: 'menuStr.remoteTitle', icon: 'layui-icon-engine', items: [entry('remote', '/adminPage/remote')] },
  ],
}
const width = (value: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value }); window.dispatchEvent(new Event('resize')) }
// 抽屜開關要等條件成立，不用固定時間：主機忙碌時固定時間會不夠
const until = (check: () => void) => vi.waitFor(check, { timeout: 10000 })
const drawerOpened = (side: 'left' | 'right') => until(() => {
  const open = document.querySelectorAll('.ant-drawer-open')
  expect(open).toHaveLength(1)
  expect(open[0]!.classList.contains(`ant-drawer-${side}`)).toBe(true)
  expect(open[0]!.contains(document.activeElement)).toBe(true)
})
const drawersClosed = (focused: Element) => until(() => {
  expect(document.querySelectorAll('.ant-drawer-open')).toHaveLength(0)
  expect(document.activeElement).toBe(focused)
})
beforeEach(() => { delete (window as Window & { __nwuAiFixReady?: boolean }).__nwuAiFixReady; vi.clearAllMocks(); resetAiFix(); localStorage.clear(); setShellMessages({ 'shellStr.aiUnavailable': 'AI chat is not enabled', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel', 'commonStr.mainNav': 'Main navigation' }) })
afterEach(() => { document.body.innerHTML = ''; localStorage.clear() })
enableAutoUnmount(afterEach)

describe('admin shell', () => {
  it('keeps the original form and renders a disabled placeholder at desktop widths', async () => {
    width(1440)
    document.body.innerHTML = '<main class="page-shell-body"><input value="initial"></main><div id="adminShellApp"></div>'
    const input = document.querySelector('input')!
    input.value = 'unsaved'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data } })
    await nextTick()
    expect(document.querySelector('.page-shell-body input')).toBe(input)
    expect(input.value).toBe('unsaved')
    expect(wrapper.text()).toContain('AI chat is not enabled')
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).disabled).toBe(true)
    // 側欄底色與選單一致（淺色），收合後選單變短也不會露出深色底
    expect(wrapper.get('.shell-left').classes()).toContain('ant-layout-sider-light')
    expect(document.body.style.getPropertyValue('--admin-shell-left')).toBe('200px')
    expect(document.body.style.getPropertyValue('--admin-shell-right')).toBe('300px')
    await wrapper.get('[aria-label="Toggle AI panel"]').trigger('click')
    expect(document.body.style.getPropertyValue('--admin-shell-right')).toBe('0px')
    expect(document.querySelector('.page-shell-body input')).toBe(input)
    expect(input.value).toBe('unsaved')
    wrapper.unmount()
    expect(document.body.style.getPropertyValue('--admin-shell-right')).toBe('')
  })
  it('uses drawers on narrow screens without changing desktop preferences', async () => {
    width(360)
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    await wrapper.get('[aria-label="Toggle AI panel"]').trigger('click')
    await nextTick()
    expect(document.querySelector('.ant-drawer')).not.toBeNull()
    expect(localStorage.getItem('nwu.shell.rightCollapsed')).toBeNull()
    wrapper.unmount()
  })
  it('opens each drawer by keyboard and returns focus after Escape', async () => {
    width(360)
    document.body.innerHTML = '<div id="adminShellApp"></div>'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data } })
    for (const [label, side] of [['Toggle AI panel', 'right'], ['Toggle menu', 'left']] as const) {
      const trigger = wrapper.get(`[aria-label="${label}"]`).element as HTMLButtonElement
      trigger.focus()
      trigger.click()
      await nextTick()
      await drawerOpened(side)
      const drawer = document.querySelector('.ant-drawer-open') as HTMLElement
      expect(drawer).not.toBeNull()
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      await nextTick()
      await drawersClosed(trigger)
      expect(document.querySelector('.ant-drawer-open')).toBeNull()
      expect(document.activeElement).toBe(trigger)
    }
    wrapper.unmount()
  })
  it('keeps Tab and Shift+Tab inside both open drawers', async () => {
    // Arrange
    // Ruling: only one group is open at a time, so links in a collapsed group can no longer be the last focus target.
    width(360)
    window.history.replaceState(null, '', '/home')
    document.body.innerHTML = '<button id="outside">Outside</button><div id="adminShellApp"></div>'
    const withMenu: ShellData = { ...data, menu }
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data: withMenu } })
    const cycle = (drawer: HTMLElement, first: HTMLElement, last: HTMLElement) => {
      drawer.focus()
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(last)
      first.focus()
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(last)
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(first)
    }
    const close = async (drawer: HTMLElement, trigger: HTMLElement) => {
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      await drawersClosed(trigger)
    }
    try {
      // Act
      const menuToggle = wrapper.get('[aria-label="Toggle menu"]').element as HTMLButtonElement
      menuToggle.click()
      await drawerOpened('left')

      // Assert
      const left = document.querySelector('.ant-drawer-open') as HTMLElement
      const titles = [...left.querySelectorAll<HTMLElement>('.ant-menu-submenu-title')]
      expect(titles.map(title => title.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
      const remote = left.querySelector<HTMLElement>('a[href="/adminPage/remote"]')!
      const hiddenAncestors: HTMLElement[] = []
      for (let el = remote.parentElement; el && el !== left; el = el.parentElement) if (getComputedStyle(el).display === 'none') hiddenAncestors.push(el)
      expect(left.contains(remote)).toBe(true)
      expect(hiddenAncestors.length).toBeGreaterThan(0)
      cycle(left, left.querySelector<HTMLElement>('.ant-drawer-close')!, titles[1]!)
      await close(left, menuToggle)
      const aiToggle = wrapper.get('[aria-label="Toggle AI panel"]').element as HTMLButtonElement
      aiToggle.click()
      await drawerOpened('right')
      const right = document.querySelector('.ant-drawer-open') as HTMLElement
      const focusable = [...right.querySelectorAll<HTMLElement>('button, a[href], input:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter(el => el.tabIndex >= 0)
      cycle(right, focusable[0]!, focusable[focusable.length - 1]!)
      await close(right, aiToggle)
    } finally {
      wrapper.unmount()
      window.history.replaceState(null, '', '/')
    }
  })
  it.each([['Toggle menu', 'Toggle AI panel', 'right'], ['Toggle AI panel', 'Toggle menu', 'left']] as const)(
    'replaces %s with %s without leaving a second modal active', async (firstLabel, secondLabel, side) => {
      width(360)
      document.body.innerHTML = '<button id="outside">Outside</button><div id="adminShellApp"></div>'
      const withMenu: ShellData = { ...data, menu }
      const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data: withMenu } })
      const first = wrapper.get(`[aria-label="${firstLabel}"]`).element as HTMLButtonElement
      const second = wrapper.get(`[aria-label="${secondLabel}"]`).element as HTMLButtonElement
      first.focus(); first.click(); await drawerOpened(side === 'right' ? 'left' : 'right')
      second.click(); await drawerOpened(side)
      expect(document.querySelectorAll('.ant-drawer-open')).toHaveLength(1)
      const active = document.querySelector(`.ant-drawer-${side}.ant-drawer-open`) as HTMLElement
      expect(active).not.toBeNull()
      document.querySelector<HTMLButtonElement>('#outside')!.focus()
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      expect(active.contains(document.activeElement)).toBe(true)
      document.querySelector<HTMLButtonElement>('#outside')!.focus()
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      expect(active.contains(document.activeElement)).toBe(true)
      active.focus()
      active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      expect(active.contains(document.activeElement)).toBe(true)
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      expect(active.contains(document.activeElement)).toBe(true)
      active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      await drawersClosed(second)
      expect(document.querySelectorAll('.ant-drawer-open')).toHaveLength(0)
      expect(document.activeElement).toBe(second)
      expect(localStorage.getItem('nwu.shell.leftCollapsed')).toBeNull()
      expect(localStorage.getItem('nwu.shell.rightCollapsed')).toBeNull()
      wrapper.unmount()
    },
  )
  it('returns focus when resizing closes an open drawer and keeps desktop preferences', async () => {
    localStorage.setItem('nwu.shell.leftCollapsed', 'true')
    localStorage.setItem('nwu.shell.rightCollapsed', 'true')
    width(360)
    document.body.innerHTML = '<div id="adminShellApp"></div>'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data } })
    const trigger = wrapper.get('[aria-label="Toggle menu"]').element as HTMLButtonElement
    trigger.focus(); trigger.click(); await drawerOpened('left')
    width(768); await nextTick()
    expect(document.querySelector('.ant-drawer-left.ant-drawer-open')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(localStorage.getItem('nwu.shell.leftCollapsed')).toBe('true')
    expect(localStorage.getItem('nwu.shell.rightCollapsed')).toBe('true')
    wrapper.unmount()
  })
  it('keeps the right drawer active across 768 and restores focus at 1280', async () => {
    localStorage.setItem('nwu.shell.leftCollapsed', 'true')
    localStorage.setItem('nwu.shell.rightCollapsed', 'true')
    width(360)
    document.body.innerHTML = '<div id="adminShellApp"></div>'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data } })
    const trigger = wrapper.get('[aria-label="Toggle AI panel"]').element as HTMLButtonElement
    trigger.focus(); trigger.click(); await drawerOpened('right')
    width(768); await nextTick()
    const drawer = document.querySelector('.ant-drawer-right.ant-drawer-open') as HTMLElement
    expect(drawer).not.toBeNull()
    const close = drawer.querySelector('button') as HTMLButtonElement
    close.focus()
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(drawer.contains(document.activeElement)).toBe(true)
    width(1280); await nextTick()
    expect(document.querySelector('.ant-drawer-right.ant-drawer-open')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(localStorage.getItem('nwu.shell.leftCollapsed')).toBe('true')
    expect(localStorage.getItem('nwu.shell.rightCollapsed')).toBe('true')
    wrapper.unmount()
  })
  it.each([['Toggle menu', 'left'], ['Toggle AI panel', 'right']] as const)('restores focus when %s toggles its own drawer closed', async (label, side) => {
    width(360)
    document.body.innerHTML = '<div id="adminShellApp"></div>'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data } })
    const trigger = wrapper.get(`[aria-label="${label}"]`).element as HTMLButtonElement
    trigger.focus(); trigger.click(); await drawerOpened(side)
    const drawer = document.querySelector('.ant-drawer-open') as HTMLElement
    drawer.focus(); trigger.click(); await nextTick()
    expect(document.querySelector('.ant-drawer-open')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    wrapper.unmount()
  })
  it('drawer nav is labelled by drawer title once', async () => {
    width(360)
    document.body.innerHTML = '<div id="adminShellApp"></div>'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data: { ...data, menu } } })
    try {
      await wrapper.get('[aria-label="Toggle menu"]').trigger('click')
      await drawerOpened('left')
      const navs = document.querySelectorAll('nav')
      expect(navs).toHaveLength(1)
      expect(navs[0]!.getAttribute('aria-label')).toBeNull()
      expect(navs[0]!.getAttribute('aria-labelledby')).toBe('shell-nav-title')
      const titles = document.querySelectorAll('#shell-nav-title')
      expect(titles).toHaveLength(1)
      expect(titles[0]!.textContent).toBe('Main navigation')
      const drawer = document.querySelector('.ant-drawer-open')!
      expect(drawer.contains(titles[0]!)).toBe(true)
      expect(drawer.textContent!.split('Main navigation')).toHaveLength(2)
    } finally {
      wrapper.unmount()
    }
  })
  it.each([[1440, 'true', 'false'], [360, 'false', 'true']] as const)('AI toggle state follows the panel at %d', async (viewport, before, after) => {
    width(viewport)
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    try {
      const toggle = wrapper.get('[aria-label="Toggle AI panel"]')
      expect(toggle.attributes('aria-expanded')).toBe(before)
      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe(after)
    } finally {
      wrapper.unmount()
    }
  })
  it('passes menu and pathname to menu', () => {
    width(1440)
    window.history.replaceState(null, '', '/home?tab=1')
    const wrapper = mount(AdminShell, { props: { data: { ...data, node: { kind: 'remote', label: 'n1' }, menu } } })
    try {
      expect(wrapper.getComponent(ShellMenu).props()).toMatchObject({ menu, pathname: '/home' })
      expect(wrapper.get('nav a[aria-current="page"]').attributes('href')).toBe('/home')
    } finally {
      wrapper.unmount()
    }
    window.history.replaceState(null, '', '/')
  })
  it('drawer reopens on the current group', async () => {
    // Arrange
    width(360)
    window.history.replaceState(null, '', '/home')
    document.body.innerHTML = '<div id="adminShellApp"></div>'
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data: { ...data, menu } }, global: { stubs: { transition: false } } })
    const toggle = wrapper.get('[aria-label="Toggle menu"]')
    const expanded = () => [...document.querySelectorAll('.ant-drawer-open .ant-menu-submenu-title')].map(title => title.getAttribute('aria-expanded'))
    const leftDrawer = () => wrapper.findAllComponents({ name: 'ADrawer' }).find(drawer => drawer.props('placement') === 'left')!
    try {
      await toggle.trigger('click')
      await drawerOpened('left')
      document.querySelectorAll<HTMLElement>('.ant-drawer-open .ant-menu-submenu-title')[1]!.click()
      await flushPromises()
      expect(expanded()).toEqual(['false', 'true'])
      document.querySelector('.ant-drawer-open')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
      await until(() => {
        expect(leftDrawer().emitted('afterOpenChange')?.at(-1)).toEqual([false])
        expect(wrapper.findComponent(ShellMenu).exists()).toBe(false)
      })
      expect(leftDrawer().emitted('afterOpenChange')?.at(-1)).toEqual([false])
      expect(wrapper.findComponent(ShellMenu).exists()).toBe(false)

      // Act
      await toggle.trigger('click')
      await drawerOpened('left')

      // Assert
      expect(expanded()).toEqual(['true', 'false'])
    } finally {
      wrapper.unmount()
      window.history.replaceState(null, '', '/')
    }
  })
  it('no getLocalType request', async () => {
    width(1440)
    // ./api 用真的實作，請求才會走到 fetch
    const actual = await vi.importActual<typeof import('./api')>('./api')
    vi.mocked(loadNginxInfo).mockImplementationOnce(actual.loadNginxInfo)
    vi.mocked(loadGeoipBadges).mockImplementationOnce(actual.loadGeoipBadges)
    const fetcher = vi.fn(async (url: string) => ({
      ok: true, status: 200, redirected: false, url,
      json: async () => ({ success: true, obj: url.includes('nginxInfo') ? { version: '1.25.0', modules: [] } : [] }),
    }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const wrapper = mount(AdminShell, { props: { data } })
      await flushPromises()
      const urls = fetcher.mock.calls.map(([url]) => url)
      expect(urls.some((url) => url.includes('nginxInfo'))).toBe(true)
      expect(urls.some((url) => url.includes('geoip/versions'))).toBe(true)
      expect(urls.filter((url) => url.includes('getLocalType'))).toEqual([])
      expect(wrapper.text()).toContain('Nginx 1.25.0')
      wrapper.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('expands a collapsed AI panel and starts a fix when the conf page asks', async () => {
    width(1440)
    localStorage.setItem('nwu.shell.rightCollapsed', 'true')
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: true })
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    await flushPromises()
    expect((window as Window & { __nwuAiFixReady?: boolean }).__nwuAiFixReady).toBe(true)
    expect(document.body.style.getPropertyValue('--admin-shell-right')).toBe('0px')
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: '{}', editMode: false } }))
    await flushPromises()
    expect(document.body.style.getPropertyValue('--admin-shell-right')).toBe('300px')
    expect(requestFix).toHaveBeenCalledWith({ json: '{}', editMode: false }, expect.any(AbortSignal))
    wrapper.unmount()
    expect('__nwuAiFixReady' in window).toBe(false)
  })
  it('opens the AI drawer on narrow screens when the conf page asks', async () => {
    width(900)
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: true })
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    await flushPromises()
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: '{}', editMode: true } }))
    await flushPromises()
    await drawerOpened('right')
    expect(document.querySelector('.ant-drawer-right.ant-drawer-open')).not.toBeNull()
    wrapper.unmount()
  })
  it('returns focus to the element that asked for the fix when the drawer closes', async () => {
    width(900)
    document.body.innerHTML = '<button id="fixBtn">Fix</button><div id="adminShellApp"></div>'
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: true })
    const wrapper = mount(AdminShell, { attachTo: '#adminShellApp', props: { data } })
    await flushPromises()
    const origin = document.querySelector<HTMLButtonElement>('#fixBtn')!
    origin.focus()
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: '{}', editMode: false } }))
    await flushPromises()
    await drawerOpened('right')
    const drawer = document.querySelector('.ant-drawer-right.ant-drawer-open') as HTMLElement
    expect(drawer).not.toBeNull()
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
    await drawersClosed(origin)
    expect(document.querySelector('.ant-drawer-right.ant-drawer-open')).toBeNull()
    expect(document.activeElement).toBe(origin)
    wrapper.unmount()
  })
  it('does not raise the ready flag when AI is not configured', async () => {
    width(1440)
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    await flushPromises()
    expect('__nwuAiFixReady' in window).toBe(false)
    wrapper.unmount()
  })
  it.each([true, false])('updates the ready flag when the AI status retry returns configured %s', async (configured) => {
    width(1440)
    vi.mocked(loadAiStatus).mockRejectedValueOnce(new Error('offline'))
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    await flushPromises()
    expect('__nwuAiFixReady' in window).toBe(false)
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured })
    await wrapper.get('.shell-ai [role="alert"] button').trigger('click')
    await flushPromises()
    expect(loadAiStatus).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.shell-ai [role="alert"]').exists()).toBe(false)
    expect((window as Window & { __nwuAiFixReady?: boolean }).__nwuAiFixReady === true).toBe(configured)
    wrapper.unmount()
    expect('__nwuAiFixReady' in window).toBe(false)
  })
  it('keeps the ready flag cleared when the AI status retry finishes after unmount', async () => {
    width(1440)
    vi.mocked(loadAiStatus).mockRejectedValueOnce(new Error('offline'))
    const wrapper = mount(AdminShell, { attachTo: document.body, props: { data } })
    await flushPromises()
    let finish!: (value: { configured: boolean }) => void
    vi.mocked(loadAiStatus).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await wrapper.get('.shell-ai [role="alert"] button').trigger('click')
    wrapper.unmount()
    finish({ configured: true })
    await flushPromises()
    expect('__nwuAiFixReady' in window).toBe(false)
  })
  it('provides the placeholder text in all supported languages', async () => {
    const fsModule = 'node:fs'
    const { readFileSync } = await import(/* @vite-ignore */ fsModule) as { readFileSync: (file: string, encoding: string) => string }
    for (const file of ['messages.properties', 'messages_zh_TW.properties', 'messages_en_US.properties']) {
      const source = readFileSync(`../src/main/resources/${file}`, 'utf8')
      expect(source).toMatch(/^shellStr\.aiUnavailable\s*=\s*\S.+$/m)
    }
  })
})
