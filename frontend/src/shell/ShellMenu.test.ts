import { mount } from '@vue/test-utils'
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

  it('renders conditional admin and sso only when present and supports collapsed navigation', async () => {
    const allowed = [...groups, { key: '2', label: 'Admin', items: [{ key: 'admin', label: 'Admin', href: '/prefix/adminPage/admin' }, { key: 'sso', label: 'SSO', href: '/prefix/adminPage/sso' }] }]
    const wrapper = mount(ShellMenu, { props: { groups: allowed, activePath: '/prefix/adminPage/sso', collapsed: false, localType: 'Local' } })
    expect(wrapper.get('a[href="/prefix/adminPage/sso"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('a[href="/prefix/adminPage/admin"]').text()).toBe('Admin')
    expect(wrapper.findAll('a[href^="javascript:"]')).toHaveLength(0)
    await wrapper.setProps({ collapsed: true })
    expect(wrapper.get('.ant-menu').classes()).toContain('ant-menu-inline-collapsed')
  })
})
