import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { setMessages } from '../shared/i18n'
import ShellMenu from './ShellMenu.vue'
import { MENU_ICONS } from './menuIcons'
import { AppstoreOutlined, DashboardOutlined } from '@ant-design/icons-vue'
import type { MenuGroup } from './types'

const groups: MenuGroup[] = [
  { key: '0', label: 'local', items: [{ key: 'basic', label: 'Basic', href: '/prefix/adminPage/basic?tab=1' }] },
  { key: '1', label: 'Remote', items: [{ key: 'docs', label: 'Docs', href: '/prefix/doc/api.html', target: '_blank' }] },
]

beforeEach(() => setMessages({ 'commonStr.mainNav': 'main navigation' }))

describe('ShellMenu', () => {
  it('renders the supplied allowed links, active path, and safe new-window attributes', () => {
    const wrapper = mount(ShellMenu, { props: { groups, activePath: '/prefix/adminPage/basic', localType: 'remote <script>literal</script>' } })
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
    const wrapper = mount(ShellMenu, { props: { groups: unnamed, activePath: '/', localType: '' } })
    const toggles = wrapper.findAll('button.shell-group-toggle')
    expect(toggles.map(button => button.attributes('aria-label'))).toEqual(['main navigation', 'Remote'])
    expect(toggles[0]!.text()).toBe('main navigation')
  })

  it('renders conditional admin and sso only when present', () => {
    const allowed = [...groups, { key: '2', label: 'Admin', items: [{ key: 'admin', label: 'Admin', href: '/prefix/adminPage/admin' }, { key: 'sso', label: 'SSO', href: '/prefix/adminPage/sso' }] }]
    const wrapper = mount(ShellMenu, { props: { groups: allowed, activePath: '/prefix/adminPage/sso', localType: 'Local' } })
    expect(wrapper.get('a[href="/prefix/adminPage/sso"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[href="/prefix/adminPage/admin"]').text()).toBe('Admin')
    expect(wrapper.findAll('a[href^="javascript:"]')).toHaveLength(0)
  })

  it('shows each group name alongside a decorative icon', () => {
    const wrapper = mount(ShellMenu, { props: { groups, activePath: '/', localType: 'Local' } })
    const toggles = wrapper.findAll('button.shell-group-toggle')
    for (const button of toggles) {
      expect(button.find('svg').attributes('aria-hidden')).toBe('true')
      expect(button.get('.shell-group-label').text()).toBe(button.attributes('aria-label'))
    }
    expect(toggles.map(button => button.attributes('aria-label'))).toEqual(['Local', 'Remote'])
  })

  it('supports keyboard opening and closing of inline groups', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, activePath: '/prefix/adminPage/basic', localType: 'Local' }, attachTo: document.body })
    await flushPromises()
    const group = wrapper.get('button[aria-label="Local"]')
    expect(group.attributes('aria-expanded')).toBe('true')
    await group.trigger('keydown.enter')
    await flushPromises()
    expect(group.attributes('aria-expanded')).toBe('false')
    expect(group.element.closest('.ant-menu-submenu-title')?.getAttribute('aria-expanded')).toBe('false')
    await group.trigger('keydown.space')
    await flushPromises()
    expect(group.attributes('aria-expanded')).toBe('true')
    expect(group.element.closest('.ant-menu-submenu-title')?.getAttribute('aria-expanded')).toBe('true')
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
      const wrapper = mount(ShellMenu, { props: { groups: visible, activePath: '/prefix/adminPage/monitor', localType: 'Local' } })
      expect(wrapper.findAll('a').map(anchor => anchor.attributes('href'))).toEqual(visible.flatMap(group => group.items.map(item => item.href)))
      expect(wrapper.findAll('a')).toHaveLength(isAdmin ? 18 : 16)
      wrapper.unmount()
    }
  })

  const iconGroups: MenuGroup[] = [{ key: '0', label: 'G', items: [
    { key: 'a', label: 'Monitor', href: '/adminPage/monitor', icon: 'chart-screen' },
    { key: 'b', label: 'Unknown', href: '/adminPage/b', icon: 'no-such' },
    { key: 'c', label: 'None', href: '/adminPage/c' },
  ] }]
  const mountIcons = () => mount(ShellMenu, { props: { groups: iconGroups, activePath: '/', localType: 'L' } })

  it('rendersMappedIconForEveryMenuItem', () => {
    const wrapper = mountIcons()
    const anchors = wrapper.findAll('li.ant-menu-item')
    expect(anchors).toHaveLength(3)
    anchors.forEach(li => expect(li.findAll('.ant-menu-item-icon, [aria-hidden="true"]').length).toBeGreaterThan(0))
    expect(wrapper.findAllComponents(DashboardOutlined)).toHaveLength(1)
    expect(Object.keys(MENU_ICONS)).toHaveLength(18)
  })

  it('fallsBackToAppstoreIconForUnknownOrMissingIcon', () => {
    const wrapper = mountIcons()
    const items = wrapper.findAll('li.ant-menu-item')
    expect(items[1]!.findComponent(AppstoreOutlined).exists()).toBe(true)
    expect(items[2]!.findComponent(AppstoreOutlined).exists()).toBe(true)
    expect(items[0]!.findComponent(DashboardOutlined).exists()).toBe(true)
  })

  it('hidesMenuItemIconsFromAssistiveTech', () => {
    const wrapper = mountIcons()
    wrapper.findAll('li.ant-menu-item').forEach(li => {
      const icon = li.get('.anticon')
      expect(icon.attributes('aria-hidden')).toBe('true')
      expect(li.get('a').text()).toBe(li.text())
    })
  })
})
