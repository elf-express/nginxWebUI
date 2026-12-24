import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { setShellMessages } from './i18n'
import ShellMenu from './ShellMenu.vue'
import { MENU_ICONS, menuIcon } from './menuIcons'
import { AppstoreOutlined, DashboardOutlined } from '@ant-design/icons-vue'
import type { ShellMenuData, ShellMenuGroup, ShellMenuItem } from '../shared/shellBootstrap'

const item = (key: string, extra: Partial<ShellMenuItem> = {}): ShellMenuItem => ({
  key, labelKey: `menuStr.${key}`, path: `/adminPage/${key}`, icon: 'layui-icon-set', target: null, activePaths: [], ...extra,
})
const home = item('monitor', { icon: 'layui-icon-chart-screen' })
const docs = item('docs', { path: '/doc/api.html', target: '_blank' })
const groups: ShellMenuGroup[] = [
  { key: 'config', labelKey: 'menuStr.groupConfig', icon: 'layui-icon-set-fill', items: [item('basic', { path: '/adminPage/basic?tab=1' })] },
  { key: 'system', labelKey: 'menuStr.remoteTitle', icon: 'layui-icon-engine', items: [docs] },
]
const menu: ShellMenuData = { home, groups }
const withGroups = (list: ShellMenuGroup[]): ShellMenuData => ({ home, groups: list })
const entries = (spec: string[][]) => spec.map(([key, icon]) => item(key!, { icon: `layui-icon-${icon}` }))
const allMenu: ShellMenuData = {
  home,
  groups: [
    { key: 'config', labelKey: 'menuStr.groupConfig', icon: 'layui-icon-set-fill', items: entries([['basic', 'set'], ['http', 'website'], ['stream', 'share'], ['upstream', 'cols'], ['server', 'transfer'], ['conf', 'ok-circle'], ['template', 'template']]) },
    { key: 'security', labelKey: 'menuStr.groupSecurity', icon: 'layui-icon-auz', items: entries([['protectionCert', 'auz'], ['crowdsecGuard', 'vercode'], ['siteResource', 'folder']]) },
    { key: 'observability', labelKey: 'menuStr.groupObservability', icon: 'layui-icon-log', items: entries([['log', 'log'], ['operateLog', 'list'], ['export', 'export']]) },
    { key: 'system', labelKey: 'menuStr.remoteTitle', icon: 'layui-icon-engine', items: [...entries([['remote', 'console'], ['admin', 'group'], ['sso', 'key']]), { ...docs, icon: 'layui-icon-read' }] },
  ],
}
const restricted: ShellMenuData = { home, groups: allMenu.groups.map(group => ({ ...group, items: group.items.filter(entry => !['admin', 'sso'].includes(entry.key)) })) }
const hrefsOf = (data: ShellMenuData) => [data.home, ...data.groups.flatMap(group => group.items)].map(entry => entry.path)
const expandedOf = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('.ant-menu-submenu-title').map(title => title.attributes('aria-expanded'))

beforeEach(() => setShellMessages({
  'commonStr.mainNav': 'main navigation', 'menuStr.remoteTitle': 'Remote', 'menuStr.groupConfig': 'Config', 'menuStr.basic': 'Basic',
  'menuStr.docs': 'Docs', 'menuStr.admin': 'Admin', 'menuStr.monitor': 'Monitor',
}))

describe('ShellMenu', () => {
  it('renders the supplied allowed links, active path, and safe new-window attributes', () => {
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/adminPage/basic' } })
    expect(wrapper.get('nav').attributes('aria-label')).toBe('main navigation')
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/adminPage/monitor', '/adminPage/basic?tab=1', '/doc/api.html'])
    expect(wrapper.get('a[href*="basic"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[target="_blank"]').attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.find('a[href="/adminPage/admin"]').exists()).toBe(false)
  })

  it('names every group button even when the group label is missing', () => {
    setShellMessages({ 'commonStr.mainNav': 'main navigation', 'menuStr.remoteTitle': 'Remote', 'menuStr.groupConfig': '' })
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/' } })
    const toggles = wrapper.findAll('.ant-menu-submenu-title')
    expect(toggles.map(title => title.text())).toEqual(['main navigation', 'Remote'])
  })

  it('renders conditional admin and sso only when present', () => {
    const allowed = withGroups([...groups, { key: '2', labelKey: 'menuStr.admin', icon: '', items: [item('admin'), item('sso')] }])
    const wrapper = mount(ShellMenu, { props: { menu: allowed, pathname: '/adminPage/sso' } })
    expect(wrapper.get('a[href="/adminPage/sso"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[href="/adminPage/admin"]').text()).toBe('Admin')
    expect(wrapper.findAll('a[href^="javascript:"]')).toHaveLength(0)
  })

  it('shows each group name alongside a decorative icon', () => {
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/' } })
    const toggles = wrapper.findAll('.ant-menu-submenu-title')
    for (const title of toggles) {
      expect(title.find('svg').attributes('aria-hidden')).toBe('true')
      expect(title.get('.shell-group-label').text()).toBe(title.text())
    }
    expect(toggles.map(title => title.text())).toEqual(['Config', 'Remote'])
  })

  it('group title has no button', async () => {
    // Arrange
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/adminPage/basic' }, attachTo: document.body })
    await flushPromises()
    const titles = wrapper.findAll('.ant-menu-submenu-title')

    // Act（逐步操作；每步之後驗一次只展開一組）
    const steps = [[1, 'Enter', ['false', 'true']], [0, ' ', ['true', 'false']], [0, 'click', ['true', 'false']], [1, 'click', ['false', 'true']], [1, 'ArrowRight', ['false', 'true']]] as const
    const seen: string[][] = []
    for (const [index, event] of steps) {
      if (event === 'click') await titles[index]!.trigger('click')
      else await titles[index]!.trigger('keydown', { key: event })
      await flushPromises()
      seen.push(expandedOf(wrapper) as string[])
    }

    // Assert
    expect(wrapper.findAll('button')).toHaveLength(0)
    // 拿掉按鈕後標題自己要能用鍵盤操作
    expect((titles[0]!.element as HTMLElement).tabIndex).toBe(0)
    expect(titles[0]!.attributes('role')).toBe('menuitem')
    expect(seen).toEqual(steps.map(([, , expected]) => expected))
    wrapper.unmount()
  })

  it('group titles are focusable menu items right after the first mount', async () => {
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/' }, attachTo: document.body })
    try {
      await nextTick()
      const titles = wrapper.findAll('.ant-menu-submenu-title')
      expect(titles.map(title => [title.attributes('tabindex'), title.attributes('role')])).toEqual([['0', 'menuitem'], ['0', 'menuitem']])
    } finally {
      wrapper.unmount()
    }
  })

  it('nav uses labelledby when given', async () => {
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/' } })
    const nav = wrapper.get('nav')
    expect(nav.attributes('id')).toBe('shell-nav')
    expect(nav.attributes('aria-label')).toBe('main navigation')
    expect(nav.attributes('aria-labelledby')).toBeUndefined()
    await wrapper.setProps({ labelledby: 'drawer-title' })
    expect(nav.attributes('aria-labelledby')).toBe('drawer-title')
    expect(nav.attributes('aria-label')).toBeUndefined()
    wrapper.unmount()
  })

  it.each([[true, 18], [false, 16]] as const)('preserves every legacy menu link (super admin %s)', (isAdmin, count) => {
    const visible = isAdmin ? allMenu : restricted

    const wrapper = mount(ShellMenu, { props: { menu: visible, pathname: '/adminPage/monitor' } })

    const hrefs = wrapper.findAll('a').map(anchor => anchor.attributes('href'))
    expect(hrefs).toEqual(hrefsOf(visible))
    expect(new Set(hrefs).size).toBe(count)
    expect(hrefs.slice(0, 2)).toEqual(['/adminPage/monitor', '/adminPage/basic'])
    wrapper.unmount()
  })

  const iconMenu = withGroups([{ key: '0', labelKey: 'menuStr.groupConfig', icon: '', items: [
    item('a', { icon: 'layui-icon-chart-screen' }), item('b', { icon: 'layui-icon-unknown' }), item('c', { icon: null as unknown as string }),
  ] }])
  const mountIcons = () => mount(ShellMenu, { props: { menu: iconMenu, pathname: '/' } })
  const groupRows = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('.ant-menu-sub li.ant-menu-item')

  it('rendersMappedIconForEveryMenuItem', () => {
    const wrapper = mountIcons()
    const anchors = groupRows(wrapper)
    expect(anchors).toHaveLength(3)
    anchors.forEach(li => expect(li.findAll('.ant-menu-item-icon, [aria-hidden="true"]').length).toBeGreaterThan(0))
    expect(wrapper.findAll('.ant-menu-sub').at(0)!.findAllComponents(DashboardOutlined)).toHaveLength(1)
    expect(Object.keys(MENU_ICONS)).toHaveLength(18)
  })

  it('unknown icon falls back to appstore', () => {
    const wrapper = mountIcons()
    const items = groupRows(wrapper)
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
    const wrapper = mount(ShellMenu, { props: { menu, pathname: '/' } })
    const links = wrapper.findAll('a')
    expect(links.map(a => [a.text(), a.attributes('href')])).toEqual([['Monitor', '/adminPage/monitor'], ['Basic', '/adminPage/basic?tab=1'], ['Docs', '/doc/api.html']])
    expect(links[1]!.attributes('target')).toBeUndefined()
    expect(links[1]!.attributes('rel')).toBeUndefined()
    expect(links[2]!.attributes()).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
  })

  it('group titles never show the node label', () => {
    const wrapper = mount(ShellMenu, { props: { menu: allMenu, pathname: '/' } })
    const labels = wrapper.findAll('.shell-group-label').map(label => label.text())
    expect(labels).toEqual(['Config', 'menuStr.groupSecurity', 'menuStr.groupObservability', 'Remote'])
  })

  it('restricted groups have no admin or sso', () => {
    const wrapper = mount(ShellMenu, { props: { menu: restricted, pathname: '/' } })
    const hrefs = wrapper.findAll('a').map(a => a.attributes('href'))
    expect(hrefs).toHaveLength(16)
    expect(hrefs).not.toContain('/adminPage/admin')
    expect(hrefs).not.toContain('/adminPage/sso')
  })

  it('menu has no separators', () => {
    const wrapper = mount(ShellMenu, { props: { menu: allMenu, pathname: '/' } })
    expect(wrapper.findAll('.ant-menu-item-divider')).toHaveLength(0)
  })

  it('every item icon matches menuIcons', () => {
    const wrapper = mount(ShellMenu, { props: { menu: allMenu, pathname: '/' } })
    const rows = wrapper.findAll('li.ant-menu-item')
    const all = [allMenu.home, ...allMenu.groups.flatMap(group => group.items)]
    expect(rows).toHaveLength(all.length)
    all.forEach((entry, index) => {
      expect(menuIcon(entry.icon), entry.key).toBe(MENU_ICONS[entry.icon.replace('layui-icon-', '')])
      expect(rows[index]!.findComponent(menuIcon(entry.icon)).exists(), entry.key).toBe(true)
    })
  })

  it('group icons follow the group data', () => {
    const extra = { key: 'x', labelKey: 'menuStr.admin', icon: 'layui-icon-other', items: [docs] }
    const wrapper = mount(ShellMenu, { props: { menu: withGroups([...allMenu.groups, extra]), pathname: '/' } })
    expect(wrapper.findAll('.shell-group-icon').map(icon => icon.classes().find(name => /^anticon-/.test(name))))
      .toEqual(['anticon-setting', 'anticon-safety-certificate', 'anticon-file-text', 'anticon-cloud-server', 'anticon-appstore'])
  })

  it('highlights sub page item', () => {
    const withSub = withGroups([{ ...groups[0]!, items: [item('basic'), item('protectionCert', { activePaths: ['/adminPage/cert', '/adminPage/denyAllow'] })] }])
    const wrapper = mount(ShellMenu, { props: { menu: withSub, pathname: '/adminPage/cert' } })
    expect(wrapper.findAll('a[aria-current="page"]').map(a => a.attributes('href'))).toEqual(['/adminPage/protectionCert'])
    expect(wrapper.findAll('li.ant-menu-item-selected')).toHaveLength(1)
  })

  it('home item sits above groups', () => {
    const wrapper = mount(ShellMenu, { props: { menu: allMenu, pathname: '/adminPage/monitor' } })

    const first = wrapper.get('ul.ant-menu-root > li')
    expect(first.classes()).toContain('ant-menu-item')
    expect(first.element.closest('.ant-menu-sub')).toBeNull()
    expect(first.get('a').attributes()).toMatchObject({ href: '/adminPage/monitor', 'aria-current': 'page' })
    expect(first.findComponent(DashboardOutlined).exists()).toBe(true)
  })

  it('exactly one group is open', async () => {
    const wrapper = mount(ShellMenu, { props: { menu: allMenu, pathname: '/adminPage/basic' }, attachTo: document.body })
    await flushPromises()

    await wrapper.findAll('.ant-menu-submenu-title')[3]!.trigger('click')
    await flushPromises()

    expect(expandedOf(wrapper)).toEqual(['false', 'false', 'false', 'true'])
    wrapper.unmount()
  })

  it.each([['click'], ['Enter'], [' ']] as const)('clicking the open group keeps it open (%s)', async event => {
    const wrapper = mount(ShellMenu, { props: { menu: allMenu, pathname: '/adminPage/log' }, attachTo: document.body })
    await flushPromises()
    const title = wrapper.findAll('.ant-menu-submenu-title')[2]!

    if (event === 'click') await title.trigger('click')
    else await title.trigger('keydown', { key: event })
    await flushPromises()

    expect(expandedOf(wrapper)).toEqual(['false', 'false', 'true', 'false'])
    expect(wrapper.get('a[href="/adminPage/log"]').isVisible()).toBe(true)
    wrapper.unmount()
  })

  it('remount returns to the current group', async () => {
    const first = mount(ShellMenu, { props: { menu: allMenu, pathname: '/adminPage/operateLog' }, attachTo: document.body })
    await flushPromises()
    await first.findAll('.ant-menu-submenu-title')[3]!.trigger('click')
    await flushPromises()
    first.unmount()

    const second = mount(ShellMenu, { props: { menu: allMenu, pathname: '/adminPage/operateLog' }, attachTo: document.body })
    await flushPromises()

    expect(expandedOf(second)).toEqual(['false', 'false', 'true', 'false'])
    second.unmount()
  })
})
