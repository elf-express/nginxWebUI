import { beforeEach, describe, expect, it } from 'vitest'
import { setMessages } from '../shared/i18n'
import { isReleaseUrl, readShellData } from './seed'

describe('readShellData', () => {
  beforeEach(() => setMessages({ 'commonStr.mainNav': 'main navigation' }))

  function fixture() {
    const seed = document.createElement('div')
    seed.dataset.ctx = '/prefix'
    seed.dataset.projectName = 'Nginx <Web>'
    seed.dataset.currentVersion = '1.0'
    seed.dataset.lang = 'en_US'
    seed.dataset.adminName = '</script><img src=x onerror=bad()>'
    seed.innerHTML = `<span data-shell-geoip data-name="Country" data-version="2026" data-exists="true"></span>
      <span data-shell-geoip data-name="untrusted name" data-cloudflare="true" data-exists="false"></span>
      <span data-shell-update data-version="2" data-url="https://github.com/elf-express/nginxWebUI/releases/tag/v2.0.0"></span>`
    const menu = document.createElement('nav')
    menu.setAttribute('aria-label', 'main navigation')
    menu.innerHTML = `<ul><li data-shell-group><a href="javascript:;">Local</a><dl><dd><a href="/prefix/adminPage/basic?x=1">Basic</a></dd><dd><a href="javascript:evil()">Bad</a></dd></dl></li><li data-shell-group><a href="javascript:;">Remote</a><dl><dd><a href="/prefix/doc/api.html" target="_blank">Docs</a></dd></dl></li></ul>`
    return { seed, menu }
  }

  it('readsLayuiIconNameFromMenuItem', () => {
    const menu = document.createElement('nav')
    menu.innerHTML = `<ul><li data-shell-group><a href="javascript:;">G</a><dl><dd><a href="/prefix/adminPage/monitor"><i class="layui-icon layui-icon-chart-screen"></i>監控</a></dd><dd><a href="/prefix/adminPage/plain">Plain</a></dd></dl></li></ul>`
    const items = readShellData(document.createElement('div'), menu).groups[0]!.items
    expect(items[0]).toMatchObject({ label: '監控', icon: 'chart-screen' })
    expect(items[1]).toEqual({ key: '0-1', label: 'Plain', href: '/prefix/adminPage/plain' })
    expect('icon' in items[1]!).toBe(false)
  })

  it('readsLayuiIconNameFromMenuItemWithExtraClasses', () => {
    const menu = document.createElement('nav')
    menu.innerHTML = `<ul><li data-shell-group><a href="javascript:;">G</a><dl><dd><a href="/prefix/adminPage/set"><i class="foo layui-icon layui-icon-set bar"></i>設定</a></dd></dl></li></ul>`
    const items = readShellData(document.createElement('div'), menu).groups[0]!.items
    expect(items[0]).toMatchObject({ label: '設定', icon: 'set' })
  })

  it('reads only whitelisted data and rendered navigation as literal text', () => {
    const { seed, menu } = fixture()
    const data = readShellData(seed, menu)
    expect(data.adminName).toBe('</script><img src=x onerror=bad()>')
    expect(data.projectName).toBe('Nginx <Web>')
    expect(data.groups.flatMap(g => g.items).map(item => item.href)).toEqual(['/prefix/adminPage/basic?x=1', '/prefix/doc/api.html'])
    expect(data.groups.flatMap(g => g.items).map(item => item.href)).not.toContain('/adminPage/admin')
    expect(data.groups[1]?.items[0]?.target).toBe('_blank')
    expect(data.geoip).toEqual([{ name: 'Country', version: '2026', exists: true }, { name: 'Cloudflare', exists: false }])
    expect(data.update).toEqual({ version: '2', url: 'https://github.com/elf-express/nginxWebUI/releases/tag/v2.0.0' })
    expect(seed.querySelector('script')).toBeNull()
  })

  it('handles missing optional fields and default language', () => {
    const { seed, menu } = fixture()
    seed.innerHTML = ''
    delete seed.dataset.lang
    const data = readShellData(seed, menu)
    expect(data.lang).toBe('zh')
    expect(data.geoip).toEqual([])
    expect(data.update).toBeUndefined()
    expect(data.brandLogoUrl).toBeUndefined()
  })

  it('retains only safe same-origin navigation and finds the translated navigation root', () => {
    const { seed, menu } = fixture()
    const container = document.createElement('div')
    container.append(menu)
    menu.querySelector('dl')!.innerHTML += `<dd><a href="JaVaScRiPt:alert(1)">bad</a></dd>
      <dd><a href="https://evil.example/path">off site</a></dd>
      <dd><a href="mailto:test@example.com">mail</a></dd>
      <dd><a href="http://[">invalid</a></dd><dd><a href="">empty</a></dd>`
    seed.dataset.brandLogoUrl = '/logo.png'
    seed.dataset.lang = 'zh_TW'
    const data = readShellData(seed, container)
    expect(data.groups.flatMap(group => group.items)).toHaveLength(2)
    expect(data.brandLogoUrl).toBe('/logo.png')
    expect(data.lang).toBe('zh_TW')
    // 導覽以結構選取，不依賴翻譯後的 aria-label
    menu.setAttribute('aria-label', 'other')
    expect(readShellData(seed, container).groups.flatMap(group => group.items)).toHaveLength(2)
    container.replaceChildren()
    expect(readShellData(seed, container).groups).toEqual([])
  })

  it('defaults missing scalar fields and handles an empty group and optional badge fields', () => {
    const seed = document.createElement('div')
    seed.innerHTML = '<span data-shell-geoip></span><span data-shell-update></span>'
    const menu = document.createElement('nav')
    menu.innerHTML = '<ul><li data-shell-group></li></ul>'
    const data = readShellData(seed, menu)
    expect(data).toMatchObject({ ctx: '', projectName: '', currentVersion: '', adminName: '', lang: 'zh' })
    expect(data.groups).toEqual([{ key: '0', label: '', items: [] }])
    expect(data.geoip).toEqual([{ name: '', exists: false }])
    expect(data.update).toBeUndefined()
  })
  const root = 'https://github.com/elf-express/nginxWebUI/releases/'
  it('keeps only the release URL and an empty version when the version is absent', () => {
    const { seed, menu } = fixture()
    const url = root + 'latest'
    seed.innerHTML = `<span data-shell-update data-url="${url}" data-docker="old" data-update="old"></span>`
    expect(readShellData(seed, menu).update).toEqual({ version: '', url })
  })

  it('rejects non-release links', () => {
    const seed = document.createElement('div')
    for (const url of ['https://example.test/a', 'javascript:alert(1)', root + '../../x', root + 'tag/v1?x=1']) {
      seed.innerHTML = `<span data-shell-update data-url="${url}"></span>`
      expect(readShellData(seed, document.createElement('nav')).update).toBeUndefined()
    }
  })

  it('isReleaseUrl matches backend rule', () => {
    const url = root + 'tag/v9.9.9'
    expect(isReleaseUrl(url)).toBe(true)
    for (const bad of [url.replace('https', 'http'), url.replace('elf-express', 'cym1102'),
      url + '?x=1', url + '"', url + ' ', url + '#', url.replace('releases/', 'releasesX/'),
      url.replace('github.com', 'github.com.evil.test'), root + '../../other/x', root + './tag/v1', root, '']) {
      expect(isReleaseUrl(bad), bad).toBe(false)
    }
  })
})
