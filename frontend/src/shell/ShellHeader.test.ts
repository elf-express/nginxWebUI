import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setShellMessages } from './i18n'
import { setMessages } from '../shared/i18n'
import { Dropdown, Modal, message } from 'ant-design-vue'
import ShellHeader from './ShellHeader.vue'
import type { HeaderAction } from './actions'
import type { ShellData } from './types'

const mocks = vi.hoisted(() => ({ loadNginxInfo: vi.fn(), loadGeoipBadges: vi.fn(), logout: vi.fn(), runHeaderAction: vi.fn() }))
vi.mock('./api', () => ({ loadNginxInfo: mocks.loadNginxInfo, loadGeoipBadges: mocks.loadGeoipBadges, logout: mocks.logout }))
vi.mock('./actions', () => ({ runHeaderAction: mocks.runHeaderAction }))

const messages = {
  'commonStr.currentUser': 'Current user', 'commonStr.userTutorial': 'Tutorial', 'commonStr.changeLang': 'Language',
  'commonStr.exit': 'Log out', 'commonStr.newVersion': 'New version', 'commonStr.goDownload': 'Download', 'nginxStr.moduleList': 'Module list',
  'nginxStr.moduleCount': 'modules', 'nginxStr.modules': 'Loaded modules', 'geoipStr.headerLabel': 'GeoIP',
  'geoipStr.notDownloaded': 'Not downloaded', 'geoipStr.statusOk': 'Healthy', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel',
  'shellStr.more': 'More options', 'shellStr.retry': 'Retry', 'shellStr.loadError': 'Unable to load information',
  'shellStr.nodeLocal': 'This machine', 'shellStr.nodeRemote': 'Remote', 'shellStr.nodeUnnamed': 'Unnamed node',
  'shellStr.nodeAriaLocal': 'Current node: local', 'shellStr.nodeAriaRemote': 'Current node: remote {0}',
  'shellStr.logo': 'Brand logo', 'baseStr.exit': 'Really log out?', 'commonStr.submit': 'Submit', 'commonStr.close': 'Close', 'shellStr.langzh': 'Simplified Chinese', 'shellStr.langzh_TW': 'Traditional Chinese', 'shellStr.langen_US': 'English',
  'commonStr.errorInfo': 'Shell error',
}
const runHandler = (action: HeaderAction, handlers: Record<HeaderAction, () => void>) => handlers[action]()
const badges = [{ name: 'Country', exists: false }, { name: 'Cloudflare', exists: true, version: '2026' }]
const data: ShellData = {
  projectName: 'Product', currentVersion: '1.0', brand: { hasLogo: false, logoUrl: null }, lang: 'en_US', messages: {},
  admin: { name: '<script>admin</script>', type: 0 }, node: { kind: 'local', label: 'Local' },
  update: { version: '2.0', url: 'https://github.com/elf-express/nginxWebUI/releases/tag/v2.0' },
  menu: { home: { key: 'monitor', labelKey: 'menuStr.monitor', path: '/adminPage/monitor', icon: 'layui-icon-chart-screen', target: null, activePaths: [] }, groups: [] },
}
beforeEach(() => { setShellMessages(messages); vi.clearAllMocks(); mocks.runHeaderAction.mockImplementation(runHandler); mocks.logout.mockResolvedValue(undefined); mocks.loadGeoipBadges.mockResolvedValue(badges); mocks.loadNginxInfo.mockResolvedValue({ version: '1.2', modules: ['http_ssl', '<script>module</script>'] }) })
afterEach(() => { Modal.destroyAll(); document.body.innerHTML = ''; localStorage.clear(); setShellMessages({}); setMessages({}); message.destroy() })

/** 「更多」選單裡的動作列 */
const moreRows = () => Array.from(document.querySelectorAll<HTMLElement>('.ant-dropdown [role="menuitem"]'))

describe('ShellHeader', () => {
  it('renders brand, literal server text, GeoIP status, flags, update, controls and actions', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.text()).toContain('Product 1.0')
    expect(wrapper.text()).toContain('<script>admin</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.text()).toContain('Not downloaded')
    expect(wrapper.text()).toContain('Cloudflare')
    expect(wrapper.get('img').attributes('src')).toBe('/img/gb.svg')
    expect(wrapper.text()).toContain('Nginx 1.2')
    for (const name of ['Tutorial', 'Language', 'Log out']) {
      const button = wrapper.findAll('button').find(b => b.text().includes(name) || b.attributes('aria-label')?.startsWith(name))
      expect(button, name).toBeDefined()
      await button!.trigger('click')
    }
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help', 'language', 'logout'])
    await wrapper.get('button[aria-label="Toggle menu"]').trigger('click')
    await wrapper.get('button[aria-label="Toggle AI panel"]').trigger('click')
    expect(wrapper.emitted('toggleLeft')).toHaveLength(1)
    expect(wrapper.emitted('toggleRight')).toHaveLength(1)
    wrapper.unmount()
  })

  it('renders each GeoIP database as its own badge so names and dates never run together', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true, rightOpen: false } })
    await flushPromises()
    const badges = wrapper.get('[data-testid="shell-geoip"]').findAll('.shell-geoip-badge')
    expect(badges.map(badge => badge.text())).toEqual(['Country Not downloaded', 'Cloudflare 2026'])
    wrapper.unmount()
  })

  it('renders logo, opens module list, and makes failed dynamic data retryable', async () => {
    mocks.loadNginxInfo.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ version: '1.3', modules: ['<script>module</script>'] })
    const wrapper = mount(ShellHeader, { props: { data: { ...data, brand: { hasLogo: true, logoUrl: '/logo.png' } }, compact: false, leftOpen: true, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('img[alt="Brand logo"]').attributes('src')).toBe('/logo.png')
    expect(wrapper.get('[role="alert"]').text()).toContain('Unable to load information')
    await wrapper.get('button[aria-label="Retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Nginx 1.3')
    await wrapper.findAll('button').find(button => button.text().includes('Nginx 1.3'))!.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('<script>module</script>')
    expect(document.body.querySelectorAll('script')).toHaveLength(0)
    wrapper.unmount()
  })

  it('falls back to the project name if the brand image cannot load', async () => {
    const wrapper = mount(ShellHeader, { props: { data: { ...data, brand: { hasLogo: true, logoUrl: '/missing.png' } }, compact: false, leftOpen: true, rightOpen: false } })
    await wrapper.get('img[alt="Brand logo"]').trigger('error')
    expect(wrapper.text()).toContain('Product 1.0')
    expect(wrapper.find('img[alt="Brand logo"]').exists()).toBe(false)
    await wrapper.setProps({ data: { ...data, brand: { hasLogo: true, logoUrl: '/new-logo.png' } } })
    expect(wrapper.get('img[alt="Brand logo"]').attributes('src')).toBe('/new-logo.png')
    wrapper.unmount()
  })

  it('keeps compact details and actions available in the dropdown', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('<script>admin</script>')
    expect(document.body.textContent).toContain('Cloudflare')
    expect(document.body.textContent).toContain('Nginx 1.2')
    for (const name of ['Tutorial', 'Log out']) {
      const row = moreRows().find(element => element.textContent?.includes(name))
      expect(row, name).toBeDefined()
      row!.click()
    }
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help', 'logout'])
    wrapper.unmount()
  })

  it.each([['help', 'Tutorial'], ['logout', 'Log out'], ['nginx', 'Nginx 1.2']] as const)('activates compact %s from its whole menu row and closes once', async (kind, label) => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    const row = moreRows().find(element => element.textContent?.includes(label))
    expect(row).toBeDefined()
    row!.click()
    await flushPromises()
    expect(wrapper.getComponent(Dropdown).props('open')).toBe(false)
    if (kind === 'nginx') expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    else expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual([kind])
    wrapper.unmount()
  })

  it.each(['Enter', ' '])('activates a compact action once on the native %s keyboard event sequence', async key => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    const row = moreRows().find(element => element.textContent?.includes('Tutorial'))!
    expect(row).toBeDefined()
    // 選單列本身接鍵盤，所以要能用 Tab 走到
    expect(row.tabIndex).toBe(0)
    row.focus()
    expect(document.activeElement).toBe(row)
    const number = key === 'Enter' ? 13 : 32
    const down = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, keyCode: number, which: number })
    row.dispatchEvent(down)
    // 動作會把焦點移到「更多」鈕；預設動作沒擋，瀏覽器會再按一次那顆鈕
    expect(down.defaultPrevented).toBe(true)
    row.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key, keyCode: number, which: number }))
    await flushPromises()
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help'])
    expect(wrapper.getComponent(Dropdown).props('open')).toBe(false)
    wrapper.unmount()
  })

  it.each([['zh', 'Simplified Chinese'], ['zh_TW', 'Traditional Chinese'], ['en_US', 'English']] as const)('exposes the current %s language in compact accessible name', async (lang, language) => {
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true, leftOpen: false, rightOpen: false } })
    expect(wrapper.get('button[aria-label]').attributes('aria-label')).toBeTruthy()
    const button = wrapper.get('button[data-shell-language]')
    expect(button.attributes('aria-label')).toContain(language)
    expect(button.attributes('aria-label')).toContain('Language')
    wrapper.unmount()
  })

  it.each([
    ['zh', 'messages.properties', '\u5207\u6362\u8bed\u8a00', '\u7b80\u4f53\u4e2d\u6587'],
    ['zh_TW', 'messages_zh_TW.properties', '\u5207\u63db\u8a9e\u8a00', '\u7e41\u9ad4\u4e2d\u6587'],
    ['en_US', 'messages_en_US.properties', 'Change language', 'English'],
  ] as const)('uses real %s properties for compact accessible names', async (lang, filename, changeLanguage, currentLanguage) => {
    const fsModule = 'node:fs'
    const { readFileSync } = await import(/* @vite-ignore */ fsModule) as { readFileSync: (file: string, encoding: string) => string }
    const source = readFileSync(`../src/main/resources/${filename}`, 'utf8')
    const dict: Record<string, string> = {}
    for (const line of source.split(/\r?\n/)) {
      const match = line.match(/^\s*([^#!\s=]+)\s*=\s*(.*)$/)
      if (match) dict[match[1]!] = match[2]!.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    }
    setShellMessages(dict)
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true, leftOpen: false, rightOpen: false } })
    expect(wrapper.get('button[data-shell-language]').attributes('aria-label')).toBe(`${changeLanguage}: ${currentLanguage}`)
    for (const name of ['shellStr.toggleLeft', 'shellStr.toggleRight', 'shellStr.more']) expect(dict[name]).toBeTruthy()
    expect(wrapper.text()).not.toContain('shellStr.')
    wrapper.unmount()
  })

  it('allows retry after a legacy action becomes available', async () => {
    mocks.runHeaderAction.mockImplementationOnce(() => { throw new Error('unavailable') })
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    const help = wrapper.findAll('button').find(button => button.text() === 'Tutorial')!
    await help.trigger('click')
    expect(wrapper.get('[role="alert"]').text()).toContain('Unable to load information')
    await wrapper.get('button[aria-label="Retry"]').trigger('click')
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help', 'help'])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([['zh', 'cn'], ['zh_TW', 'tw'], ['en_US', 'gb']] as const)('retains controls and a language flag in compact mode for %s', async (lang, flag) => {
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true, leftOpen: false, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.find(`img[src="/img/${flag}.svg"]`).exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Toggle menu"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Toggle AI panel"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="More options"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('update link in normal header', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true, rightOpen: false } })
    await flushPromises()
    const links = wrapper.findAll('a[data-shell-update-link]')
    expect(links).toHaveLength(1)
    expect(links[0].attributes()).toMatchObject({ href: data.update!.url, target: '_blank', rel: 'noopener noreferrer' })
    expect(links[0].text()).toBe('New version 2.0 Download')
    await links[0].trigger('click')
    expect(mocks.runHeaderAction).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each(['row click', 'Enter'])('compact update %s opens link once', async method => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false, rightOpen: false }, attachTo: document.body })
    try {
      await wrapper.get('button[aria-label="More options"]').trigger('click')
      await flushPromises()
      const link = document.querySelector<HTMLAnchorElement>('.ant-dropdown a[data-shell-update-link]')!
      expect(link).toBeTruthy()
      if (method === 'row click') link.closest('li')!.click()
      else {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', keyCode: 13 })
        if (link.dispatchEvent(event)) link.click()
      }
      await flushPromises()
      expect(open).toHaveBeenCalledExactlyOnceWith(data.update!.url, '_blank', 'noopener,noreferrer')
      expect(mocks.runHeaderAction).not.toHaveBeenCalled()
      expect(wrapper.getComponent(Dropdown).props('open')).toBe(false)
    } finally {
      open.mockRestore()
      wrapper.unmount()
    }
  })

  it('no update link without data', async () => {
    const wrapper = mount(ShellHeader, { props: { data: { ...data, update: null }, compact: false, leftOpen: false, rightOpen: false }, attachTo: document.body })
    expect(wrapper.find('[data-shell-update-link]').exists()).toBe(false)
    await wrapper.setProps({ compact: true })
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-shell-update-link]')).toBeNull()
    wrapper.unmount()
  })

  const mountWide = () => mount(ShellHeader, { props: { data, compact: false, leftOpen: true, rightOpen: false } })
  const geoip = (wrapper: ReturnType<typeof mountWide>) => wrapper.get('[data-testid="shell-geoip"]')

  it('geoip badges come from versions endpoint', async () => {
    mocks.loadGeoipBadges.mockResolvedValue([{ name: 'ASN', exists: true, version: '2026-02-02' }])
    const wrapper = mountWide()
    await flushPromises()
    expect(mocks.loadGeoipBadges).toHaveBeenCalledTimes(1)
    expect(geoip(wrapper).findAll('.shell-geoip-badge').map(badge => badge.text())).toEqual(['ASN 2026-02-02'])
    wrapper.unmount()
  })

  it('geoip failure shows retry and keeps the rest', async () => {
    mocks.loadGeoipBadges.mockRejectedValue(new Error('offline'))
    const wrapper = mountWide()
    await flushPromises()
    expect(geoip(wrapper).text()).toContain('Unable to load information')
    expect(geoip(wrapper).get('button').text()).toBe('Retry')
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('Nginx 1.2')
    expect(wrapper.text()).toContain('<script>admin</script>')
    wrapper.unmount()
  })

  it('retry reloads geoip', async () => {
    mocks.loadGeoipBadges.mockRejectedValueOnce(new Error('offline'))
    const wrapper = mountWide()
    await flushPromises()
    await geoip(wrapper).get('button').trigger('click')
    await flushPromises()
    expect(mocks.loadGeoipBadges).toHaveBeenCalledTimes(2)
    expect(mocks.loadNginxInfo).toHaveBeenCalledTimes(1)
    expect(geoip(wrapper).findAll('.shell-geoip-badge')).toHaveLength(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('retries geoip from the compact menu', async () => {
    mocks.loadGeoipBadges.mockRejectedValueOnce(new Error('offline'))
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false, rightOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    const alert = document.querySelector('.ant-dropdown [role="alert"]')!
    expect(alert.textContent).toContain('Unable to load information')
    alert.closest<HTMLElement>('[role="menuitem"]')!.click()
    await flushPromises()
    expect(mocks.loadGeoipBadges).toHaveBeenCalledTimes(2)
    expect(mocks.loadNginxInfo).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('badge without version shows statusOk', async () => {
    mocks.loadGeoipBadges.mockResolvedValue([{ name: 'City', exists: true }])
    const wrapper = mountWide()
    await flushPromises()
    expect(geoip(wrapper).get('.shell-geoip-badge').text()).toBe('City Healthy')
    wrapper.unmount()
  })

  it('flag and links are same-origin relative', async () => {
    const wrapper = mountWide()
    await flushPromises()
    expect(wrapper.get('img').attributes('src')).toBe('/img/gb.svg')
    expect(wrapper.findAll('a').map(anchor => anchor.attributes('href'))).toEqual([data.update!.url])
    wrapper.unmount()
  })

  it('admin name is literal', async () => {
    const wrapper = mountWide()
    await flushPromises()
    expect(wrapper.text()).toContain('Current user: <script>admin</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    wrapper.unmount()
  })

  it('nginx and geoip errors are independent', async () => {
    mocks.loadNginxInfo.mockRejectedValueOnce(new Error('offline'))
    const wrapper = mountWide()
    await flushPromises()
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
    expect(geoip(wrapper).find('[role="alert"]').exists()).toBe(false)
    expect(geoip(wrapper).findAll('.shell-geoip-badge')).toHaveLength(2)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(mocks.loadNginxInfo).toHaveBeenCalledTimes(2)
    expect(mocks.loadGeoipBadges).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  const mountHeader = async (props: Partial<{ data: ShellData; compact: boolean; leftOpen: boolean; rightOpen: boolean }> = {}) => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true, rightOpen: false, ...props }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }
  const openMore = async (wrapper: Awaited<ReturnType<typeof mountHeader>>) => {
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
  }
  const clickText = async (wrapper: Awaited<ReturnType<typeof mountHeader>>, name: string) => {
    await wrapper.findAll('button').find(button => button.text() === name)!.trigger('click')
    await flushPromises()
  }

  it('help opens Vue dialog', async () => {
    const wrapper = await mountHeader()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await clickText(wrapper, 'Tutorial')
    const image = document.querySelector('[role="dialog"] img')!
    expect(image.getAttribute('src')).toBe('/img/help/en_US.svg')
    expect(image.getAttribute('alt')).toBe('Tutorial')
    wrapper.unmount()
  })

  it('language opens LanguageDialog with current lang', async () => {
    const wrapper = await mountHeader({ data: { ...data, lang: 'zh_TW' } })
    await wrapper.get('button[data-shell-language]').trigger('click')
    await flushPromises()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('.ant-modal-title')!.textContent).toBe('Language')
    expect(dialog.querySelector('.ant-radio-wrapper-checked')!.textContent).toContain('繁體中文')
    wrapper.unmount()
  })

  const confirmButton = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal-confirm-btns button')).find(button => button.textContent === name)!

  it('logout confirm uses shell dictionary', async () => {
    localStorage.setItem('autoKey', 'key')
    localStorage.setItem('time', '1')
    const wrapper = await mountHeader()
    await clickText(wrapper, 'Log out')
    expect(document.querySelector('.ant-modal-confirm-content')!.textContent).toBe('Really log out?')
    expect(confirmButton('Submit')).toBeDefined()
    confirmButton('Close').click()
    await flushPromises()
    expect(mocks.logout).not.toHaveBeenCalled()
    expect([localStorage.getItem('autoKey'), localStorage.getItem('time')]).toEqual(['key', '1'])
    wrapper.unmount()
  })

  it('logout failure stays, shows one shell error and can retry', async () => {
    localStorage.setItem('autoKey', 'key')
    localStorage.setItem('time', '1')
    localStorage.setItem('other', 'kept')
    const actual = await vi.importActual<typeof import('./api')>('./api')
    const stored: (string | null)[] = []
    const navigate = vi.fn()
    vi.stubGlobal('fetch', vi.fn(() => {
      stored.push(localStorage.getItem('autoKey'), localStorage.getItem('time'))
      return Promise.reject(new TypeError('Failed to fetch'))
    }))
    mocks.logout.mockImplementation(() => actual.logout(navigate))
    setMessages({ 'commonStr.errorInfo': 'Page error' })
    const error = vi.spyOn(message, 'error').mockImplementation(vi.fn())
    const wrapper = await mountHeader()
    try {
      await clickText(wrapper, 'Log out')
      confirmButton('Submit').click()
      await flushPromises()
      expect(error.mock.calls).toEqual([['Shell error']])
      expect(navigate).not.toHaveBeenCalled()
      expect(stored).toEqual([null, null])
      expect(localStorage.getItem('other')).toBe('kept')
      Modal.destroyAll()
      await flushPromises()
      await clickText(wrapper, 'Log out')
      confirmButton('Submit').click()
      await flushPromises()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      error.mockRestore()
      vi.unstubAllGlobals()
      wrapper.unmount()
    }
  })

  it('restricted admin has no language button', async () => {
    const limited: ShellData = { ...data, admin: { name: 'limited', type: 1 } }
    const wrapper = await mountHeader({ data: limited })
    const languageButtons = () => document.querySelectorAll('[data-shell-language], [aria-label^="Language"]').length
    expect(languageButtons()).toBe(0)
    await wrapper.setProps({ compact: true })
    await openMore(wrapper)
    expect(languageButtons()).toBe(0)
    expect(document.body.textContent).not.toContain('English')
    await wrapper.setProps({ data })
    expect(languageButtons()).toBe(1)
    await wrapper.setProps({ compact: false })
    expect(languageButtons()).toBe(1)
    wrapper.unmount()
  })

  it('wide language button name includes visible language', async () => {
    const wrapper = await mountHeader({ data: { ...data, lang: 'zh_TW' } })
    const button = wrapper.get('button[data-shell-language]')
    expect(button.attributes('aria-label')).toBe('Language: Traditional Chinese')
    expect(button.text()).toBe('Traditional Chinese')
    wrapper.unmount()
  })

  it('nginx button has no aria-label', async () => {
    const wrapper = await mountHeader()
    const button = wrapper.findAll('button').find(element => element.text().includes('Nginx 1.2'))!
    expect(button.attributes('aria-label')).toBeUndefined()
    wrapper.unmount()
  })

  it('toggle buttons expose aria-controls and aria-expanded', async () => {
    const wrapper = await mountHeader({ leftOpen: false, rightOpen: true })
    const left = wrapper.get('button[aria-label="Toggle menu"]')
    const right = wrapper.get('button[aria-label="Toggle AI panel"]')
    expect(left.attributes('aria-controls')).toBe('shell-nav')
    expect([left.attributes('aria-expanded'), right.attributes('aria-expanded')]).toEqual(['false', 'true'])
    await wrapper.setProps({ leftOpen: true, rightOpen: false })
    expect([left.attributes('aria-expanded'), right.attributes('aria-expanded')]).toEqual(['true', 'false'])
    wrapper.unmount()
  })

  it('compact more menu has no nested buttons', async () => {
    mocks.loadNginxInfo.mockRejectedValue(new Error('offline'))
    mocks.loadGeoipBadges.mockResolvedValue(badges)
    const wrapper = await mountHeader({ compact: true })
    await openMore(wrapper)
    expect(moreRows().length).toBeGreaterThan(0)
    expect(document.querySelectorAll('[role="menuitem"] button')).toHaveLength(0)
    const title = document.querySelector('.ant-dropdown-menu-item-group-title')!
    expect(title.textContent).toContain('Current user: <script>admin</script>')
    expect(title.textContent).toContain('Cloudflare 2026')
    for (const row of moreRows()) {
      // 群組本身也是 li，動作列放進去會變成 li 包 li
      expect(row.closest('.ant-dropdown-menu-item-group')).toBeNull()
      expect(row.textContent).not.toContain('Current user')
      expect(row.textContent).not.toContain('Cloudflare')
    }
    wrapper.unmount()
  })

  it('every compact menuitem triggers an action', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    mocks.loadGeoipBadges.mockRejectedValue(new Error('offline'))
    const wrapper = await mountHeader({ compact: true })
    const count = () => mocks.runHeaderAction.mock.calls.length + mocks.loadNginxInfo.mock.calls.length
      + mocks.loadGeoipBadges.mock.calls.length + open.mock.calls.length + document.querySelectorAll('[role="dialog"] table').length
    try {
      // GeoIP 重試、Nginx、教學、登出、新版
      for (let index = 0; index < 5; index++) {
        await openMore(wrapper)
        expect(moreRows()).toHaveLength(5)
        const row = moreRows()[index]!
        const before = count()
        row.click()
        await flushPromises()
        expect(count(), row.textContent!).toBe(before + 1)
        expect(wrapper.getComponent(Dropdown).props('open'), row.textContent!).toBe(false)
      }
    } finally {
      open.mockRestore()
      wrapper.unmount()
    }
  })

  it.each(['resolves', 'rejects'] as const)('rows stay reachable by keyboard when node data %s after the menu opened', async (outcome) => {
    let finishNginx!: () => void
    let finishGeoip!: () => void
    mocks.loadNginxInfo.mockReturnValue(new Promise((resolve, reject) => {
      finishNginx = () => { if (outcome === 'resolves') resolve({ version: '1.2', modules: [] }); else reject(new Error('offline')) }
    }))
    mocks.loadGeoipBadges.mockReturnValue(new Promise((resolve, reject) => {
      finishGeoip = () => { if (outcome === 'resolves') resolve(badges); else reject(new Error('offline')) }
    }))
    const wrapper = await mountHeader({ compact: true })
    const tabIndexes = () => moreRows().filter(row => !row.querySelector('[data-shell-update-link]')).map(row => row.tabIndex)
    try {
      await openMore(wrapper)
      expect(tabIndexes()).toEqual([0, 0])
      finishNginx()
      await flushPromises()
      expect(tabIndexes()).toEqual([0, 0, 0])
      finishGeoip()
      await flushPromises()
      expect(tabIndexes()).toEqual(outcome === 'resolves' ? [0, 0, 0] : [0, 0, 0, 0])
    } finally {
      wrapper.unmount()
    }
  })

  it('nginx error row retries from the compact menu', async () => {
    mocks.loadNginxInfo.mockRejectedValueOnce(new Error('offline'))
    const wrapper = await mountHeader({ compact: true })
    await openMore(wrapper)
    const row = moreRows().find(element => element.textContent?.includes('Retry'))!
    expect(row.textContent).toContain('Unable to load information')
    row.click()
    await flushPromises()
    expect(mocks.loadNginxInfo).toHaveBeenCalledTimes(2)
    expect(mocks.loadGeoipBadges).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  const remote: ShellData = { ...data, node: { kind: 'remote', label: 'node-1' } }

  it.each([false, true])('node label shows local and remote (compact %s)', async (compact) => {
    const wrapper = await mountHeader({ compact })
    const local = wrapper.get('.shell-node')
    expect(local.element.tagName).toBe('SPAN')
    expect(local.attributes('role')).toBe('note')
    expect(local.attributes('tabindex')).toBe('0')
    expect(local.element.closest('button, a')).toBeNull()
    expect(local.find('.anticon-desktop').exists()).toBe(true)
    expect(local.find('.shell-node-prefix').exists()).toBe(false)
    expect(wrapper.get('.shell-brand').element.nextElementSibling).toBe(local.element)
    expect(local.element.nextElementSibling?.getAttribute('aria-label')).toBe('Toggle AI panel')
    await wrapper.setProps({ data: remote })
    const node = wrapper.get('.shell-node')
    expect(node.find('.anticon-cloud-server').exists()).toBe(true)
    expect(node.find('.anticon-desktop').exists()).toBe(false)
    expect(node.get('.shell-node-prefix').text()).toBe('Remote')
    expect(node.get('.shell-node-name').text()).toBe('node-1')
    wrapper.unmount()
  })

  it.each([
    ['local', ' n1 ', 'n1', 'Current node: local'],
    ['remote', ' n1 ', 'n1', 'Current node: remote n1'],
    ['local', '', 'This machine', 'Current node: local'],
    ['local', '  ', 'This machine', 'Current node: local'],
    ['remote', '', 'Unnamed node', 'Current node: remote Unnamed node'],
    ['remote', '  ', 'Unnamed node', 'Current node: remote Unnamed node'],
  ] as const)('node label trims and falls back (%s %j)', async (kind, label, name, aria) => {
    const wrapper = await mountHeader({ data: { ...data, node: { kind, label } } })
    const node = wrapper.get('.shell-node')
    expect(node.get('.shell-node-name').text()).toBe(name)
    expect(node.attributes('aria-label')).toBe(aria)
    wrapper.unmount()
  })

  it('node label name equals tooltip', async () => {
    const full = 'node-1 with a rather long description'
    const wrapper = await mountHeader({ data: { ...data, node: { kind: 'remote', label: full } } })
    const node = wrapper.get('.shell-node')
    expect(node.attributes('aria-label')).toBe(`Current node: remote ${full}`)
    for (const inner of node.findAll('.shell-node > *')) expect(inner.attributes('aria-hidden'), inner.html()).toBe('true')
    await node.trigger('focus')
    await vi.waitFor(() => expect(document.querySelector('.ant-tooltip-inner')).not.toBeNull())
    expect(document.querySelector('.ant-tooltip-inner')!.textContent).toBe(node.attributes('aria-label'))
    wrapper.unmount()
  })

  it('node label is literal', async () => {
    const wrapper = await mountHeader({ data: { ...data, node: { kind: 'remote', label: '<i>n</i>' } } })
    const node = wrapper.get('.shell-node')
    expect(node.get('.shell-node-name').text()).toBe('<i>n</i>')
    expect(node.find('i').exists()).toBe(false)
    expect(document.querySelectorAll('.shell-header i')).toHaveLength(0)
    wrapper.unmount()
  })
})
