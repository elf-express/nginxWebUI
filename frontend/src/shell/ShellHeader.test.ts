import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setShellMessages } from './i18n'
import { Dropdown } from 'ant-design-vue'
import ShellHeader from './ShellHeader.vue'
import type { ShellData } from './types'

const mocks = vi.hoisted(() => ({ loadNginxInfo: vi.fn(), loadGeoipBadges: vi.fn(), runHeaderAction: vi.fn() }))
vi.mock('./api', () => ({ loadNginxInfo: mocks.loadNginxInfo, loadGeoipBadges: mocks.loadGeoipBadges }))
vi.mock('./actions', () => ({ runHeaderAction: mocks.runHeaderAction }))

const messages = {
  'commonStr.currentUser': 'Current user', 'commonStr.userTutorial': 'Tutorial', 'commonStr.changeLang': 'Language',
  'commonStr.exit': 'Log out', 'commonStr.newVersion': 'New version', 'commonStr.goDownload': 'Download', 'nginxStr.moduleList': 'Module list',
  'nginxStr.moduleCount': 'modules', 'nginxStr.modules': 'Loaded modules', 'geoipStr.headerLabel': 'GeoIP',
  'geoipStr.notDownloaded': 'Not downloaded', 'geoipStr.statusOk': 'Healthy', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel',
  'shellStr.more': 'More options', 'shellStr.retry': 'Retry', 'shellStr.loadError': 'Unable to load information',
  'shellStr.logo': 'Brand logo', 'shellStr.langzh': 'Simplified Chinese', 'shellStr.langzh_TW': 'Traditional Chinese', 'shellStr.langen_US': 'English',
}
const badges = [{ name: 'Country', exists: false }, { name: 'Cloudflare', exists: true, version: '2026' }]
const data: ShellData = {
  projectName: 'Product', currentVersion: '1.0', brand: { hasLogo: false, logoUrl: null }, lang: 'en_US', messages: {},
  admin: { name: '<script>admin</script>', type: 0 }, node: { kind: 'local', label: 'Local' },
  update: { version: '2.0', url: 'https://github.com/elf-express/nginxWebUI/releases/tag/v2.0' }, menu: { groups: [] },
}
beforeEach(() => { setShellMessages(messages); vi.clearAllMocks(); mocks.loadGeoipBadges.mockResolvedValue(badges); mocks.loadNginxInfo.mockResolvedValue({ version: '1.2', modules: ['http_ssl', '<script>module</script>'] }) })
afterEach(() => setShellMessages({}))

describe('ShellHeader', () => {
  it('renders brand, literal server text, GeoIP status, flags, update, controls and actions', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.text()).toContain('Product 1.0')
    expect(wrapper.text()).toContain('<script>admin</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.text()).toContain('Not downloaded')
    expect(wrapper.text()).toContain('Cloudflare')
    expect(wrapper.get('img').attributes('src')).toBe('/img/gb.svg')
    expect(wrapper.text()).toContain('Nginx 1.2')
    for (const name of ['Tutorial', 'Language', 'Log out']) {
      const button = wrapper.findAll('button').find(b => b.text().includes(name) || b.attributes('aria-label') === name)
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
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true } })
    await flushPromises()
    const badges = wrapper.get('[data-testid="shell-geoip"]').findAll('.shell-geoip-badge')
    expect(badges.map(badge => badge.text())).toEqual(['Country Not downloaded', 'Cloudflare 2026'])
    wrapper.unmount()
  })

  it('renders logo, opens module list, and makes failed dynamic data retryable', async () => {
    mocks.loadNginxInfo.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ version: '1.3', modules: ['<script>module</script>'] })
    const wrapper = mount(ShellHeader, { props: { data: { ...data, brand: { hasLogo: true, logoUrl: '/logo.png' } }, compact: false, leftOpen: true }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('img[alt="Brand logo"]').attributes('src')).toBe('/logo.png')
    expect(wrapper.get('[role="alert"]').text()).toContain('Unable to load information')
    await wrapper.get('button[aria-label="Retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Nginx 1.3')
    await wrapper.get('button[aria-label="Module list"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('<script>module</script>')
    expect(document.body.querySelectorAll('script')).toHaveLength(0)
    wrapper.unmount()
  })

  it('falls back to the project name if the brand image cannot load', async () => {
    const wrapper = mount(ShellHeader, { props: { data: { ...data, brand: { hasLogo: true, logoUrl: '/missing.png' } }, compact: false, leftOpen: true } })
    await wrapper.get('img[alt="Brand logo"]').trigger('error')
    expect(wrapper.text()).toContain('Product 1.0')
    expect(wrapper.find('img[alt="Brand logo"]').exists()).toBe(false)
    await wrapper.setProps({ data: { ...data, brand: { hasLogo: true, logoUrl: '/new-logo.png' } } })
    expect(wrapper.get('img[alt="Brand logo"]').attributes('src')).toBe('/new-logo.png')
    wrapper.unmount()
  })

  it('keeps compact details and actions available in the dropdown', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('<script>admin</script>')
    expect(document.body.textContent).toContain('Cloudflare')
    expect(document.body.textContent).toContain('Nginx 1.2')
    for (const name of ['Tutorial', 'Log out']) {
      const button = Array.from(document.body.querySelectorAll('button')).find(element => element.textContent?.includes(name))
      expect(button, name).toBeDefined()
      button!.click()
    }
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help', 'logout'])
    wrapper.unmount()
  })

  it.each([['help', 'Tutorial'], ['logout', 'Log out'], ['nginx', 'Nginx 1.2']] as const)('activates compact %s from its whole menu row and closes once', async (kind, label) => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    const row = Array.from(document.querySelectorAll('.ant-dropdown li')).find(element => element.textContent?.includes(label)) as HTMLElement | undefined
    expect(row).toBeDefined()
    row!.click()
    await flushPromises()
    expect(wrapper.getComponent(Dropdown).props('open')).toBe(false)
    if (kind === 'nginx') expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    else expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual([kind])
    wrapper.unmount()
  })

  it.each(['Enter', ' '])('activates a compact action once on the native %s keyboard event sequence', async key => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    const button = Array.from(document.querySelectorAll('.ant-dropdown button')).find(element => element.textContent?.includes('Tutorial')) as HTMLButtonElement
    expect(button).toBeDefined()
    button.focus()
    const number = key === 'Enter' ? 13 : 32
    const down = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, keyCode: number, which: number })
    if (button.dispatchEvent(down)) {
      if (key === 'Enter') button.click()
      button.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key, keyCode: number, which: number }))
      if (key === ' ') button.click()
    }
    await flushPromises()
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help'])
    expect(wrapper.getComponent(Dropdown).props('open')).toBe(false)
    wrapper.unmount()
  })

  it.each([['zh', 'Simplified Chinese'], ['zh_TW', 'Traditional Chinese'], ['en_US', 'English']] as const)('exposes the current %s language in compact accessible name', async (lang, language) => {
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true, leftOpen: false } })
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
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true, leftOpen: false } })
    expect(wrapper.get('button[data-shell-language]').attributes('aria-label')).toBe(`${changeLanguage}: ${currentLanguage}`)
    for (const name of ['shellStr.toggleLeft', 'shellStr.toggleRight', 'shellStr.more']) expect(dict[name]).toBeTruthy()
    expect(wrapper.text()).not.toContain('shellStr.')
    wrapper.unmount()
  })

  it('allows retry after a legacy action becomes available', async () => {
    mocks.runHeaderAction.mockImplementationOnce(() => { throw new Error('unavailable') })
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true }, attachTo: document.body })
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
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true, leftOpen: false }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.find(`img[src="/img/${flag}.svg"]`).exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Toggle menu"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Toggle AI panel"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="More options"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('update link in normal header', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false, leftOpen: true } })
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
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false }, attachTo: document.body })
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
    const wrapper = mount(ShellHeader, { props: { data: { ...data, update: null }, compact: false, leftOpen: false }, attachTo: document.body })
    expect(wrapper.find('[data-shell-update-link]').exists()).toBe(false)
    await wrapper.setProps({ compact: true })
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-shell-update-link]')).toBeNull()
    wrapper.unmount()
  })

  const mountWide = () => mount(ShellHeader, { props: { data, compact: false, leftOpen: true } })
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
    const wrapper = mount(ShellHeader, { props: { data, compact: true, leftOpen: false }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    const alert = document.querySelector('.ant-dropdown [role="alert"]')!
    expect(alert.textContent).toContain('Unable to load information')
    alert.querySelector('button')!.click()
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
})
