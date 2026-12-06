import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { setMessages } from '../shared/i18n'
import ShellMenu from './ShellMenu.vue'
import type { MenuGroup } from './types'

const groups: MenuGroup[] = [
  { key: '0', label: 'local', items: [{ key: 'basic', label: 'Basic', href: '/prefix/adminPage/basic?tab=1' }] },
  { key: '1', label: 'Remote', items: [{ key: 'docs', label: 'Docs', href: '/prefix/doc/api.html', target: '_blank' }] },
]

beforeEach(() => setMessages({ 'commonStr.mainNav': 'main navigation' }))

describe('ShellMenu', () => {
  it('renders the supplied allowed links, active path, and safe new-window attributes', () => {
    const wrapper = mount(ShellMenu, { props: { groups, activePath: '/prefix/adminPage/basic', collapsed: false, localType: 'remote <script>literal</script>' } })
    expect(wrapper.get('nav').attributes('aria-label')).toBe('main navigation')
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/prefix/adminPage/basic?tab=1', '/prefix/doc/api.html'])
    expect(wrapper.get('a[href*="basic"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[target="_blank"]').attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.text()).toContain('remote <script>literal</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.find('a[href="/prefix/adminPage/admin"]').exists()).toBe(false)
  })

  it('names every group button even when the local type and group label are missing', () => {
    const unnamed: MenuGroup[] = [{ ...groups[0]!, label: '' }, groups[1]!]
    const wrapper = mount(ShellMenu, { props: { groups: unnamed, activePath: '/', collapsed: false, localType: '' } })
    const toggles = wrapper.findAll('button.shell-group-toggle')
    expect(toggles.map(button => button.attributes('aria-label'))).toEqual(['main navigation', 'Remote'])
    expect(toggles[0]!.text()).toBe('main navigation')
  })

  it('renders conditional admin and sso only when present and supports collapsed navigation', async () => {
    const allowed = [...groups, { key: '2', label: 'Admin', items: [{ key: 'admin', label: 'Admin', href: '/prefix/adminPage/admin' }, { key: 'sso', label: 'SSO', href: '/prefix/adminPage/sso' }] }]
    const wrapper = mount(ShellMenu, { props: { groups: allowed, activePath: '/prefix/adminPage/sso', collapsed: false, localType: 'Local' } })
    expect(wrapper.get('a[href="/prefix/adminPage/sso"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[href="/prefix/adminPage/admin"]').text()).toBe('Admin')
    expect(wrapper.findAll('a[href^="javascript:"]')).toHaveLength(0)
    await wrapper.setProps({ collapsed: true })
    expect(wrapper.get('.ant-menu').classes()).toContain('ant-menu-inline-collapsed')
  })

  it('shows a group icon and keeps the full name accessible when collapsed', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, activePath: '/', collapsed: false, localType: 'Local' } })
    const toggles = () => wrapper.findAll('button.shell-group-toggle')
    expect(toggles().every(button => button.find('svg').exists())).toBe(true)
    expect(toggles()[0]!.find('.shell-group-label').text()).toBe('Local')
    await wrapper.setProps({ collapsed: true })
    for (const button of toggles()) {
      expect(button.find('svg').attributes('aria-hidden')).toBe('true')
      expect(button.find('.shell-group-label').exists()).toBe(false)
      expect(button.find('.shell-visually-hidden').text()).toBe(button.attributes('aria-label'))
    }
    expect(toggles().map(button => button.attributes('aria-label'))).toEqual(['Local', 'Remote'])
  })

  it.each([false, true])('supports keyboard opening and closing groups with collapsed=%s', async collapsed => {
    const wrapper = mount(ShellMenu, { props: { groups, activePath: '/prefix/adminPage/basic', collapsed, localType: 'Local' }, attachTo: document.body })
    await flushPromises()
    const group = wrapper.get('button[aria-label="Local"]')
    expect(group.attributes('aria-expanded')).toBe(collapsed ? 'false' : 'true')
    await group.trigger('keydown.enter')
    await flushPromises()
    if (collapsed) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(group.attributes('aria-expanded')).toBe(collapsed ? 'true' : 'false')
    expect(group.element.closest('.ant-menu-submenu-title')?.getAttribute('aria-expanded')).toBe(collapsed ? 'true' : 'false')
    if (collapsed) expect(document.querySelector('a[href="/prefix/adminPage/basic?tab=1"]')).not.toBeNull()
    await group.trigger('keydown.space')
    await flushPromises()
    expect(group.attributes('aria-expanded')).toBe(collapsed ? 'false' : 'true')
    expect(group.element.closest('.ant-menu-submenu-title')?.getAttribute('aria-expanded')).toBe(collapsed ? 'false' : 'true')
    wrapper.unmount()
  })

  it('preserves every legacy menu link for both administrator and restricted users', () => {
    const main = ['monitor', 'basic', 'http', 'server', 'stream', 'upstream', 'conf', 'template', 'siteResource', 'protectionCert', 'crowdsecGuard', 'log', 'operateLog', 'export']
    const allGroups: MenuGroup[] = [
      { key: '0', label: 'Local', items: main.map(path => ({ key: path, label: path, href: `/prefix/adminPage/${path}` })) },
      { key: '1', label: 'Remote', items: [{ key: 'remote', label: 'remote', href: '/prefix/adminPage/remote' }, { key: 'admin', label: 'admin', href: '/prefix/adminPage/admin' }, { key: 'sso', label: 'sso', href: '/prefix/adminPage/sso' }, { key: 'doc', label: 'doc', href: '/prefix/doc/api.html', target: '_blank' }] },
    ]
    for (const isAdmin of [false, true]) {
      const visible = allGroups.map(group => ({ ...group, items: group.items.filter(item => isAdmin || !['admin', 'sso'].includes(item.key)) }))
      const wrapper = mount(ShellMenu, { props: { groups: visible, activePath: '/prefix/adminPage/monitor', collapsed: false, localType: 'Local' } })
      expect(wrapper.findAll('a').map(anchor => anchor.attributes('href'))).toEqual(visible.flatMap(group => group.items.map(item => item.href)))
      expect(wrapper.findAll('a')).toHaveLength(isAdmin ? 18 : 16)
      wrapper.unmount()
    }
  })
})
