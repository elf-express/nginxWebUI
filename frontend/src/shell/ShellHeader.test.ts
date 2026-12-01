import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMessages } from '../shared/i18n'
import ShellHeader from './ShellHeader.vue'
import type { ShellBootData } from './types'

const mocks = vi.hoisted(() => ({ loadNginxInfo: vi.fn(), runHeaderAction: vi.fn() }))
vi.mock('./api', () => ({ loadNginxInfo: mocks.loadNginxInfo }))
vi.mock('./actions', () => ({ runHeaderAction: mocks.runHeaderAction }))

const messages = {
  'commonStr.currentUser': 'Current user', 'commonStr.userTutorial': 'Tutorial', 'commonStr.changeLang': 'Language',
  'commonStr.exit': 'Log out', 'commonStr.newVersion': 'New version', 'nginxStr.moduleList': 'Module list',
  'nginxStr.moduleCount': 'modules', 'nginxStr.modules': 'Loaded modules', 'geoipStr.headerLabel': 'GeoIP',
  'geoipStr.notDownloaded': 'Not downloaded', 'shellStr.toggleLeft': 'Toggle menu', 'shellStr.toggleRight': 'Toggle AI panel',
  'shellStr.more': 'More options', 'shellStr.retry': 'Retry', 'shellStr.loadError': 'Unable to load information',
  'shellStr.logo': 'Brand logo', 'shellStr.langzh': 'Simplified Chinese', 'shellStr.langzh_TW': 'Traditional Chinese', 'shellStr.langen_US': 'English',
}
const data: ShellBootData = {
  ctx: '/prefix', projectName: 'Product', currentVersion: '1.0', adminName: '<script>admin</script>', lang: 'en_US', groups: [],
  geoip: [{ name: 'Country', exists: false }, { name: 'Cloudflare', exists: true, version: '2026' }],
  update: { version: '2.0', url: 'https://example.test/update', docker: 'image', update: 'text' },
}
beforeEach(() => { setMessages(messages); vi.clearAllMocks(); mocks.loadNginxInfo.mockResolvedValue({ version: '1.2', modules: ['http_ssl', '<script>module</script>'] }) })
afterEach(() => setMessages({}))

describe('ShellHeader', () => {
  it('renders brand, literal server text, GeoIP status, flags, update, controls and actions', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: false }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.text()).toContain('Product 1.0')
    expect(wrapper.text()).toContain('<script>admin</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.text()).toContain('Not downloaded')
    expect(wrapper.text()).toContain('Cloudflare')
    expect(wrapper.get('img').attributes('src')).toBe('/prefix/img/gb.svg')
    expect(wrapper.text()).toContain('Nginx 1.2')
    for (const name of ['Tutorial', 'Language', 'Log out', 'New version 2.0']) {
      const button = wrapper.findAll('button').find(b => b.text().includes(name) || b.attributes('aria-label') === name)
      expect(button, name).toBeDefined()
      await button!.trigger('click')
    }
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help', 'language', 'logout', 'update'])
    await wrapper.get('button[aria-label="Toggle menu"]').trigger('click')
    await wrapper.get('button[aria-label="Toggle AI panel"]').trigger('click')
    expect(wrapper.emitted('toggleLeft')).toHaveLength(1)
    expect(wrapper.emitted('toggleRight')).toHaveLength(1)
    wrapper.unmount()
  })

  it('renders logo, opens module list, and makes failed dynamic data retryable', async () => {
    mocks.loadNginxInfo.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ version: '1.3', modules: ['<script>module</script>'] })
    const wrapper = mount(ShellHeader, { props: { data: { ...data, brandLogoUrl: '/logo.png' }, compact: false }, attachTo: document.body })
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
    const wrapper = mount(ShellHeader, { props: { data: { ...data, brandLogoUrl: '/missing.png' }, compact: false } })
    await wrapper.get('img[alt="Brand logo"]').trigger('error')
    expect(wrapper.text()).toContain('Product 1.0')
    expect(wrapper.find('img[alt="Brand logo"]').exists()).toBe(false)
    await wrapper.setProps({ data: { ...data, brandLogoUrl: '/new-logo.png' } })
    expect(wrapper.get('img[alt="Brand logo"]').attributes('src')).toBe('/new-logo.png')
    wrapper.unmount()
  })

  it('keeps compact details and actions available in the dropdown', async () => {
    const wrapper = mount(ShellHeader, { props: { data, compact: true }, attachTo: document.body })
    await flushPromises()
    await wrapper.get('button[aria-label="More options"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('<script>admin</script>')
    expect(document.body.textContent).toContain('Cloudflare')
    expect(document.body.textContent).toContain('Nginx 1.2')
    for (const name of ['Tutorial', 'Log out', 'New version 2.0']) {
      const button = Array.from(document.body.querySelectorAll('button')).find(element => element.textContent?.includes(name))
      expect(button, name).toBeDefined()
      button!.click()
    }
    expect(mocks.runHeaderAction.mock.calls.map(call => call[0])).toEqual(['help', 'logout', 'update'])
    wrapper.unmount()
  })

  it('allows retry after a legacy action becomes available', async () => {
    mocks.runHeaderAction.mockImplementationOnce(() => { throw new Error('unavailable') })
    const wrapper = mount(ShellHeader, { props: { data, compact: false }, attachTo: document.body })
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
    const wrapper = mount(ShellHeader, { props: { data: { ...data, lang }, compact: true }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.find(`img[src="/prefix/img/${flag}.svg"]`).exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Toggle menu"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Toggle AI panel"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="More options"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
