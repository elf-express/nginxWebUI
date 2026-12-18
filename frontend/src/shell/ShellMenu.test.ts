import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { setShellMessages } from './i18n'
import ShellMenu from './ShellMenu.vue'
import { MENU_ICONS, menuIcon } from './menuIcons'
import { AppstoreOutlined, DashboardOutlined } from '@ant-design/icons-vue'
import type { ShellMenuGroup, ShellMenuItem } from '../shared/shellBootstrap'

const item = (key: string, extra: Partial<ShellMenuItem> = {}): ShellMenuItem => ({
  key, labelKey: `menuStr.${key}`, path: `/adminPage/${key}`, icon: 'layui-icon-set', target: null, separatorAfter: false, activePaths: [], ...extra,
})
const docs = item('docs', { path: '/doc/api.html', target: '_blank' })
const groups: ShellMenuGroup[] = [
  { key: 'node', dynamic: 'nodeLabel', icon: 'layui-icon-engine', items: [item('basic', { path: '/adminPage/basic?tab=1' })] },
  { key: 'system', labelKey: 'menuStr.remoteTitle', icon: 'layui-icon-set-fill', items: [docs] },
]
const main = [
  ['monitor', 'chart-screen'], ['basic', 'set'], ['http', 'website'], ['server', 'transfer'], ['stream', 'share'], ['upstream', 'cols'],
  ['conf', 'ok-circle'], ['template', 'template'], ['siteResource', 'folder'], ['protectionCert', 'auz'], ['crowdsecGuard', 'vercode'],
  ['log', 'log'], ['operateLog', 'list'], ['export', 'export'],
].map(([key, icon]) => item(key!, { icon: `layui-icon-${icon}`, separatorAfter: key === 'monitor' || key === 'upstream' }))
const allGroups: ShellMenuGroup[] = [
  { key: 'node', dynamic: 'nodeLabel', icon: 'layui-icon-engine', items: main },
  { key: 'system', labelKey: 'menuStr.remoteTitle', icon: 'layui-icon-set-fill', items: [item('remote', { icon: 'layui-icon-console' }), item('admin', { icon: 'layui-icon-group' }), item('sso', { icon: 'layui-icon-key' }), { ...docs, icon: 'layui-icon-read' }] },
]
const restricted = allGroups.map(group => ({ ...group, items: group.items.filter(entry => !['admin', 'sso'].includes(entry.key)) }))

beforeEach(() => setShellMessages({ 'commonStr.mainNav': 'main navigation', 'menuStr.remoteTitle': 'Remote', 'menuStr.basic': 'Basic', 'menuStr.docs': 'Docs', 'menuStr.admin': 'Admin' }))

describe('ShellMenu', () => {
  it('renders the supplied allowed links, active path, and safe new-window attributes', () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/adminPage/basic', nodeLabel: 'remote <script>literal</script>' } })
    expect(wrapper.get('nav').attributes('aria-label')).toBe('main navigation')
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/adminPage/basic?tab=1', '/doc/api.html'])
    expect(wrapper.get('a[href*="basic"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[target="_blank"]').attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.text()).toContain('remote <script>literal</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.find('a[href="/adminPage/admin"]').exists()).toBe(false)
  })

  it('names every group button even when the local type and group label are missing', () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/', nodeLabel: '' } })
    const toggles = wrapper.findAll('button.shell-group-toggle')
    expect(toggles.map(button => button.attributes('aria-label'))).toEqual(['main navigation', 'Remote'])
    expect(toggles[0]!.text()).toBe('main navigation')
  })

  it('renders conditional admin and sso only when present', () => {
    const allowed = [...groups, { key: '2', labelKey: 'menuStr.admin', icon: '', items: [item('admin'), item('sso')] }]
    const wrapper = mount(ShellMenu, { props: { groups: allowed, pathname: '/adminPage/sso', nodeLabel: 'Local' } })
    expect(wrapper.get('a[href="/adminPage/sso"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[href="/adminPage/admin"]').text()).toBe('Admin')
    expect(wrapper.findAll('a[href^="javascript:"]')).toHaveLength(0)
  })

  it('shows each group name alongside a decorative icon', () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/', nodeLabel: 'Local' } })
    const toggles = wrapper.findAll('button.shell-group-toggle')
    for (const button of toggles) {
      expect(button.find('svg').attributes('aria-hidden')).toBe('true')
      expect(button.get('.shell-group-label').text()).toBe(button.attributes('aria-label'))
    }
    expect(toggles.map(button => button.attributes('aria-label'))).toEqual(['Local', 'Remote'])
  })

  it('supports keyboard opening and closing of inline groups', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/adminPage/basic', nodeLabel: 'Local' }, attachTo: document.body })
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
    for (const isAdmin of [false, true]) {
      const visible = isAdmin ? allGroups : restricted
      const wrapper = mount(ShellMenu, { props: { groups: visible, pathname: '/adminPage/monitor', nodeLabel: 'Local' } })
      expect(wrapper.findAll('a').map(anchor => anchor.attributes('href'))).toEqual(visible.flatMap(group => group.items.map(entry => entry.path)))
      expect(wrapper.findAll('a')).toHaveLength(isAdmin ? 18 : 16)
      wrapper.unmount()
    }
  })

  const iconGroups: ShellMenuGroup[] = [{ key: '0', dynamic: 'nodeLabel', icon: '', items: [
    item('a', { icon: 'layui-icon-chart-screen' }), item('b', { icon: 'layui-icon-unknown' }), item('c', { icon: null as unknown as string }),
  ] }]
  const mountIcons = () => mount(ShellMenu, { props: { groups: iconGroups, pathname: '/', nodeLabel: 'L' } })

  it('rendersMappedIconForEveryMenuItem', () => {
    const wrapper = mountIcons()
    const anchors = wrapper.findAll('li.ant-menu-item')
    expect(anchors).toHaveLength(3)
    anchors.forEach(li => expect(li.findAll('.ant-menu-item-icon, [aria-hidden="true"]').length).toBeGreaterThan(0))
    expect(wrapper.findAllComponents(DashboardOutlined)).toHaveLength(1)
    expect(Object.keys(MENU_ICONS)).toHaveLength(18)
  })

  it('unknown icon falls back to appstore', () => {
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

  it('renders items from bootstrap groups', () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/', nodeLabel: 'n1' } })
    const links = wrapper.findAll('a')
    expect(links.map(a => [a.text(), a.attributes('href')])).toEqual([['Basic', '/adminPage/basic?tab=1'], ['Docs', '/doc/api.html']])
    expect(links[0]!.attributes('target')).toBeUndefined()
    expect(links[0]!.attributes('rel')).toBeUndefined()
    expect(links[1]!.attributes()).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
  })

  it('first group shows node label', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/', nodeLabel: 'n1' } })
    expect(wrapper.get('.shell-group-label').text()).toBe('n1')
    await wrapper.setProps({ nodeLabel: '' })
    expect(wrapper.get('.shell-group-label').text()).toBe('main navigation')
  })

  it('restricted groups have no admin or sso', () => {
    const wrapper = mount(ShellMenu, { props: { groups: restricted, pathname: '/', nodeLabel: 'L' } })
    const hrefs = wrapper.findAll('a').map(a => a.attributes('href'))
    expect(hrefs).toHaveLength(16)
    expect(hrefs).not.toContain('/adminPage/admin')
    expect(hrefs).not.toContain('/adminPage/sso')
  })

  it('separator after monitor and upstream', () => {
    const wrapper = mount(ShellMenu, { props: { groups: allGroups, pathname: '/', nodeLabel: 'L' } })
    const dividers = wrapper.findAll('li.ant-menu-item-divider')
    expect(dividers.map(li => li.element.previousElementSibling?.querySelector('a')?.getAttribute('href'))).toEqual(['/adminPage/monitor', '/adminPage/upstream'])
  })

  it('every item icon matches menuIcons', () => {
    const wrapper = mount(ShellMenu, { props: { groups: allGroups, pathname: '/', nodeLabel: 'L' } })
    const rows = wrapper.findAll('li.ant-menu-item')
    const entries = allGroups.flatMap(group => group.items)
    expect(rows).toHaveLength(entries.length)
    entries.forEach((entry, index) => {
      expect(menuIcon(entry.icon), entry.key).toBe(MENU_ICONS[entry.icon.replace('layui-icon-', '')])
      expect(rows[index]!.findComponent(menuIcon(entry.icon)).exists(), entry.key).toBe(true)
    })
  })

  it('group icons follow the group data', () => {
    const wrapper = mount(ShellMenu, { props: { groups: [...groups, { key: 'x', labelKey: 'menuStr.admin', icon: 'layui-icon-other', items: [docs] }], pathname: '/', nodeLabel: 'L' } })
    expect(wrapper.findAll('.shell-group-icon').map(icon => icon.classes().find(name => /^anticon-/.test(name)))).toEqual(['anticon-cloud-server', 'anticon-setting', 'anticon-appstore'])
  })

  it('highlights sub page item', () => {
    const withSub = [{ ...groups[0]!, items: [item('basic'), item('protectionCert', { activePaths: ['/adminPage/cert', '/adminPage/denyAllow'] })] }]
    const wrapper = mount(ShellMenu, { props: { groups: withSub, pathname: '/adminPage/cert', nodeLabel: 'L' } })
    expect(wrapper.findAll('a[aria-current="page"]').map(a => a.attributes('href'))).toEqual(['/adminPage/protectionCert'])
    expect(wrapper.findAll('li.ant-menu-item-selected')).toHaveLength(1)
  })
})
