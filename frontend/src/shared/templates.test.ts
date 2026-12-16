import { beforeEach, expect, it, vi } from 'vitest'
import { get, post } from './http'
import { setMessages, t } from './i18n'
import {
  fetchGroupI18n, fetchTemplateParams, fetchTemplates, filterTemplates, groupLabel, groupTemplates,
  type TemplateOption,
} from './templates'

vi.mock('./http', () => ({ get: vi.fn(), post: vi.fn() }))

const groupI18n = { rateLimit: 'templateGroup.rateLimit', upstream_ext: 'templateGroup.upstreamExt' }

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({
    'templateGroup.rateLimit': 'Rate limiting',
    'templateGroup.upstreamExt': 'Upstream extensions',
    'templateGroup.custom': 'Custom Templates',
  })
})

const list: TemplateOption[] = [
  { id: '1', name: 'limit_req', groupName: 'rateLimit' },
  { id: '2', name: 'my (special).*', groupName: null },
  { id: '3', name: 'fair', groupName: 'upstream_ext' },
  { id: '4', name: 'conn', groupName: 'rateLimit' },
  { id: '5', name: 'other', groupName: '' },
]

it('fetchTemplates posts getTemplate', async () => {
  vi.mocked(post).mockResolvedValue([{ id: '1', name: 'a' }])
  expect(await fetchTemplates()).toEqual([{ id: '1', name: 'a' }])
  expect(post).toHaveBeenCalledWith('/adminPage/template/getTemplate')
})

it('fetchTemplates tolerates null obj', async () => {
  vi.mocked(post).mockResolvedValue(null)
  expect(await fetchTemplates()).toEqual([])
})

it('fetchGroupI18n returns the static group map without any pageData request', async () => {
  // E-585：groupI18n 是 GROUP_DEFS 的靜態對照，不該為了拿它打整份 template pageData（1+2N 查詢）
  expect(await fetchGroupI18n()).toEqual({
    proxy: 'templateGroup.proxy',
    cache: 'templateGroup.cache',
    cors: 'templateGroup.cors',
    rateLimit: 'templateGroup.rateLimit',
    security: 'templateGroup.security',
    geoip: 'templateGroup.geoip',
    crowdsec: 'templateGroup.crowdsec',
    compress: 'templateGroup.compress',
    observe: 'templateGroup.observe',
    auth: 'templateGroup.auth',
    njs: 'templateGroup.njs',
    keyval: 'templateGroup.keyval',
    util: 'templateGroup.util',
    media: 'templateGroup.media',
    realtime: 'templateGroup.realtime',
    waf: 'templateGroup.waf',
    upstream_ext: 'templateGroup.upstreamExt',
    mail: 'templateGroup.mail',
  })
  expect(get).not.toHaveBeenCalled()
})

it('fetchTemplateParams maps paramList name and value', async () => {
  vi.mocked(get).mockResolvedValue({ template: { id: '1' }, paramList: [{ id: 'p', name: 'a', value: 'b', templateId: '1' }] })
  expect(await fetchTemplateParams('1')).toEqual([{ name: 'a', value: 'b' }])
  expect(get).toHaveBeenCalledWith('/adminPage/template/detail', { id: '1' })
  vi.mocked(get).mockResolvedValue({ template: { id: '1' } })
  expect(await fetchTemplateParams('1')).toEqual([])
})

it('groupLabel translates known key and custom', () => {
  expect(groupLabel('rateLimit', groupI18n)).toBe(t('templateGroup.rateLimit'))
  expect(groupLabel('upstream_ext', groupI18n)).toBe(t('templateGroup.upstreamExt'))
  expect(groupLabel(null, groupI18n)).toBe(t('templateGroup.custom'))
  expect(groupLabel(undefined, groupI18n)).toBe(t('templateGroup.custom'))
  expect(groupLabel('', groupI18n)).toBe(t('templateGroup.custom'))
  expect(groupLabel('myGroup', groupI18n)).toBe('myGroup')
})

it('filterTemplates matches name or group case-insensitively', () => {
  expect(filterTemplates(list, '', groupI18n)).toEqual(list)
  expect(filterTemplates(list, '   ', groupI18n)).toEqual(list)
  expect(filterTemplates(list, 'RATE', groupI18n).map(x => x.id)).toEqual(['1', '4'])
  expect(filterTemplates(list, 'LIMIT_REQ', groupI18n).map(x => x.id)).toEqual(['1'])
  // 譯名也比對
  expect(filterTemplates(list, 'extensions', groupI18n).map(x => x.id)).toEqual(['3'])
  expect(filterTemplates(list, 'custom', groupI18n).map(x => x.id)).toEqual(['2', '5'])
})

it('filterTemplates treats regex characters literally', () => {
  expect(() => filterTemplates(list, '(', groupI18n)).not.toThrow()
  expect(filterTemplates(list, '(', groupI18n).map(x => x.id)).toEqual(['2'])
  expect(filterTemplates(list, '.*', groupI18n).map(x => x.id)).toEqual(['2'])
  expect(filterTemplates(list, '[', groupI18n)).toEqual([])
})

it('groupTemplates keeps first-seen order', () => {
  const groups = groupTemplates(list, groupI18n)
  expect(groups.map(g => g.key)).toEqual(['rateLimit', 'templateGroup.custom', 'upstream_ext'])
  expect(groups.map(g => g.label)).toEqual(['Rate limiting', 'Custom Templates', 'Upstream extensions'])
  expect(groups[0].items.map(x => x.id)).toEqual(['1', '4'])
  expect(groups[1].items.map(x => x.id)).toEqual(['2', '5'])
  expect(groupTemplates([], groupI18n)).toEqual([])
})
