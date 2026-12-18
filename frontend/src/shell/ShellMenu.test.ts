import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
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
    const toggles = wrapper.findAll('.ant-menu-submenu-title')
    expect(toggles.map(title => title.text())).toEqual(['main navigation', 'Remote'])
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
    const toggles = wrapper.findAll('.ant-menu-submenu-title')
    for (const title of toggles) {
      expect(title.find('svg').attributes('aria-hidden')).toBe('true')
      expect(title.get('.shell-group-label').text()).toBe(title.text())
    }
    expect(toggles.map(title => title.text())).toEqual(['Local', 'Remote'])
  })

  it('group title has no button', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/adminPage/basic', nodeLabel: 'Local' }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('button')).toHaveLength(0)
    const group = wrapper.get('.ant-menu-submenu-title')
    expect(group.text()).toBe('Local')
    expect(group.attributes('aria-expanded')).toBe('true')
    // 拿掉按鈕後標題自己要能用鍵盤操作
    expect((group.element as HTMLElement).tabIndex).toBe(0)
    expect(group.attributes('role')).toBe('menuitem')
    for (const [event, expanded] of [['Enter', 'false'], [' ', 'true'], ['click', 'false'], ['click', 'true'], ['ArrowRight', 'true']] as const) {
      if (event === 'click') await group.trigger('click')
      else await group.trigger('keydown', { key: event })
      await flushPromises()
      expect(group.element.closest('.ant-menu-submenu-title')?.getAttribute('aria-expanded'), event).toBe(expanded)
    }
    wrapper.unmount()
  })

  it('group titles are focusable menu items right after the first mount', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/', nodeLabel: 'Local' }, attachTo: document.body })
    try {
      await nextTick()
      const titles = wrapper.findAll('.ant-menu-submenu-title')
      expect(titles.map(title => [title.attributes('tabindex'), title.attributes('role')])).toEqual([['0', 'menuitem'], ['0', 'menuitem']])
    } finally {
      wrapper.unmount()
    }
  })

  it('nav uses labelledby when given', async () => {
    const wrapper = mount(ShellMenu, { props: { groups, pathname: '/', nodeLabel: 'L' } })
    const nav = wrapper.get('nav')
    expect(nav.attributes('id')).toBe('shell-nav')
    expect(nav.attributes('aria-label')).toBe('main navigation')
    expect(nav.attributes('aria-labelledby')).toBeUndefined()
    await wrapper.setProps({ labelledby: 'drawer-title' })
    expect(nav.attributes('aria-labelledby')).toBe('drawer-title')
    expect(nav.attributes('aria-label')).toBeUndefined()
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
