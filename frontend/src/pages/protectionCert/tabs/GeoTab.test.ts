/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Collapse, Modal, message } from 'ant-design-vue'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { fetchCountries, fetchGeoRule, hasGeoIp2, saveGeoRule } from '../api'
import type { Continent, GeoRule } from '../types'
import GeoTab from './GeoTab.vue'

const lang = vi.hoisted(() => ({ value: '' }))
vi.mock('../api', () => ({ hasGeoIp2: vi.fn(), fetchCountries: vi.fn(), fetchGeoRule: vi.fn(), saveGeoRule: vi.fn() }))
vi.mock('../../../shared/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/i18n')>()),
  getLang: () => lang.value,
}))
enableAutoUnmount(afterEach)

// 用後端真正的 countries.json（亞洲 51 國）
const COUNTRIES: Continent[] = JSON.parse(readFileSync(resolve(process.cwd(), '../src/main/resources/countries.json'), 'utf8'))
const countries = (): Continent[] => structuredClone(COUNTRIES)
const rule = (extra: Partial<GeoRule> = {}): GeoRule => ({ id: 'r1', mode: 1, countries: 'TW,JP', enable: true, ...extra })

beforeEach(() => {
  vi.clearAllMocks()
  lang.value = ''
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(hasGeoIp2).mockResolvedValue(true)
  vi.mocked(fetchCountries).mockResolvedValue(countries())
  vi.mocked(fetchGeoRule).mockResolvedValue(rule())
  vi.mocked(saveGeoRule).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountTab(superAdmin = true) {
  const w = mount(GeoTab, { props: { superAdmin } })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof mountTab>>
const headers = (w: W) => w.findAll('.ant-collapse-header')
const headerOf = (w: W, key: string) => headers(w).find((h) => h.text().startsWith(`geoStr.${key}`))!
const activeItems = (w: W) => w.findAll('.ant-collapse-item-active').map((i) => i.get('.ant-collapse-header').text().replace('geoStr.selectAll', ''))
const badges = (w: W) => w.findAll('.geo-selected').map((b) => b.text())
const box = (w: W, code: string) => w.get<HTMLInputElement>(`input[type=checkbox][value="${code}"]`).element
const action = (w: W, name: string) => w.find(`button[data-action="${name}"]`)
const search = async (w: W, value: string) => {
  await w.get('#geo-search').setValue(value)
  await flushPromises()
}
const expand = async (w: W, key: string) => {
  await headerOf(w, key).trigger('click')
  await flushPromises()
}

it('form waits for hasGeoIp2', async () => {
  vi.mocked(hasGeoIp2).mockReturnValue(new Promise(() => {}))
  const w = await mountTab()
  expect(w.find('#geo-search').exists()).toBe(false)
  expect(w.find('.ant-alert').exists()).toBe(false)
  expect(w.find('.ant-collapse').exists()).toBe(false)
  expect(fetchCountries).toHaveBeenCalledTimes(1)
  expect(fetchGeoRule).toHaveBeenCalledTimes(1)
})

it('missing module shows warning only', async () => {
  vi.mocked(hasGeoIp2).mockResolvedValue(false)
  const w = await mountTab()
  expect(w.get('.ant-alert-error').text()).toBe('geoStr.noGeoip')
  expect(w.find('#geo-search').exists()).toBe(false)
  expect(w.find('.ant-collapse').exists()).toBe(false)
  expect(w.find('button').exists()).toBe(false)
})

it('hasGeoIp2 failure still shows form', async () => {
  vi.mocked(hasGeoIp2).mockRejectedValue(new ApiError('', 500))
  const w = await mountTab()
  expect(w.find('#geo-search').exists()).toBe(true)
  expect(headers(w)).toHaveLength(6)
})

it('countries null shows error and reload', async () => {
  vi.mocked(fetchCountries).mockResolvedValue(null)
  const w = await mountTab()
  expect(w.text()).toContain('commonStr.errorInfo')
  expect(action(w, 'geo-reload').text()).toBe('spaStr.reload')
  expect(w.find('.ant-collapse').exists()).toBe(false)
})

it('countries failure shows error', async () => {
  vi.mocked(fetchCountries).mockRejectedValue(new TypeError('x'))
  const w = await mountTab()
  expect(w.text()).toContain('commonStr.errorInfo')
  expect(action(w, 'geo-reload').exists()).toBe(true)
})

it('detail failure shows error', async () => {
  vi.mocked(fetchGeoRule).mockRejectedValue(new ApiError('', 500))
  const w = await mountTab()
  expect(w.text()).toContain('commonStr.errorInfo')
  expect(action(w, 'geo-reload').exists()).toBe(true)
  expect(w.find('.ant-collapse').exists()).toBe(false)
})

it('reload button retries all three', async () => {
  vi.mocked(fetchGeoRule).mockRejectedValueOnce(new ApiError('', 500))
  const w = await mountTab()
  await action(w, 'geo-reload').trigger('click')
  await flushPromises()
  expect(hasGeoIp2).toHaveBeenCalledTimes(2)
  expect(fetchCountries).toHaveBeenCalledTimes(2)
  expect(fetchGeoRule).toHaveBeenCalledTimes(2)
  expect(action(w, 'geo-reload').exists()).toBe(false)
  expect(headers(w)).toHaveLength(6)
  expect(badges(w)).toEqual(['TW ×', 'JP ×'])
})

it('six continents collapsed and accordion', async () => {
  const w = await mountTab()
  expect(headers(w).map((h) => h.text().replace('geoStr.selectAll', ''))).toEqual([
    'geoStr.asia', 'geoStr.europe', 'geoStr.northAmerica', 'geoStr.southAmerica', 'geoStr.oceania', 'geoStr.africa',
  ])
  expect(activeItems(w)).toEqual([])
  expect(w.getComponent(Collapse).props('accordion')).toBe(true)
  await expand(w, 'asia')
  expect(activeItems(w)).toEqual(['geoStr.asia'])
  await expand(w, 'europe')
  expect(activeItems(w)).toEqual(['geoStr.europe'])
  await expand(w, 'europe')
  expect(activeItems(w)).toEqual([])
})

it('mode from rule and default allow', async () => {
  const w = await mountTab()
  expect(w.get<HTMLInputElement>('input[type=radio][value="1"]').element.checked).toBe(true)
  expect(w.get<HTMLInputElement>('input[type=radio][value="0"]').element.checked).toBe(false)
  expect(w.text()).toContain('geoStr.allow')
  expect(w.text()).toContain('geoStr.deny')

  vi.mocked(fetchGeoRule).mockResolvedValue(null)
  const empty = await mountTab()
  expect(empty.get<HTMLInputElement>('input[type=radio][value="0"]').element.checked).toBe(true)
  expect(empty.get('.geo-selected-box').text()).toBe('--')
  expect(badges(empty)).toEqual([])
})

it('badges in order and remove', async () => {
  const w = await mountTab()
  expect(badges(w)).toEqual(['TW ×', 'JP ×'])
  await expand(w, 'asia')
  expect(box(w, 'JP').checked).toBe(true)
  await w.findAll('.geo-selected').find((b) => b.text() === 'JP ×')!.trigger('click')
  await flushPromises()
  expect(badges(w)).toEqual(['TW ×'])
  expect(box(w, 'JP').checked).toBe(false)
  expect(box(w, 'TW').checked).toBe(true)
  await w.get('input[type=checkbox][value="KR"]').setValue(true)
  expect(badges(w)).toEqual(['TW ×', 'KR ×'])
})

it('select all adds continent and keeps panels', async () => {
  vi.mocked(fetchGeoRule).mockResolvedValue(rule({ countries: 'US' }))
  const w = await mountTab()
  const asia = headerOf(w, 'asia')
  await asia.get('button[data-action="select-all"]').trigger('click')
  await flushPromises()
  expect(badges(w)).toHaveLength(52)
  expect(badges(w)[0]).toBe('US ×')
  expect(new Set(badges(w)).size).toBe(52)
  expect(activeItems(w)).toEqual([])
  await asia.get('button[data-action="select-all"]').trigger('click')
  expect(badges(w)).toHaveLength(52)
})

it('select all while searching adds whole continent', async () => {
  vi.mocked(fetchGeoRule).mockResolvedValue(null)
  const w = await mountTab()
  await search(w, 'japan')
  expect(headers(w)).toHaveLength(1)
  await headerOf(w, 'asia').get('button[data-action="select-all"]').trigger('click')
  await flushPromises()
  expect(badges(w)).toHaveLength(51)
  expect(badges(w)).toContain('TW ×')
})

it('search expands matching continents and hides others', async () => {
  const w = await mountTab()
  await search(w, 'japan')
  expect(headers(w).map((h) => h.text().replace('geoStr.selectAll', ''))).toEqual(['geoStr.asia'])
  expect(w.getComponent(Collapse).props('activeKey')).toEqual(['asia'])
  expect(w.getComponent(Collapse).props('accordion')).toBe(false)
  expect(w.findAll('label.geo-country').map((l) => l.text())).toEqual(['JP 日本'])
  await expand(w, 'asia')
  expect(w.getComponent(Collapse).props('activeKey')).toEqual([])
  await expand(w, 'asia')
  expect(w.getComponent(Collapse).props('activeKey')).toEqual(['asia'])
  await search(w, 'a')
  expect(w.getComponent(Collapse).props('activeKey')).toEqual(
    expect.arrayContaining(['asia', 'europe', 'northAmerica', 'southAmerica', 'oceania', 'africa']),
  )
})

it('clear search collapses and restores accordion', async () => {
  const w = await mountTab()
  await search(w, 'japan')
  await search(w, '  ')
  expect(headers(w)).toHaveLength(6)
  expect(activeItems(w)).toEqual([])
  expect(w.getComponent(Collapse).props('accordion')).toBe(true)
  expect(w.get('#geo-search').attributes('placeholder')).toBe('geoStr.search...')
})

it('labels follow language', async () => {
  lang.value = 'en_US'
  const w = await mountTab()
  await expand(w, 'asia')
  const labels = w.findAll('label.geo-country').map((l) => l.text())
  expect(labels).toContain('TW Taiwan')
  expect(labels).toHaveLength(51)
})

it('submit sends params and disables while pending', async () => {
  let resolve!: () => void
  vi.mocked(saveGeoRule).mockReturnValue(new Promise<void>((r) => { resolve = r }))
  const w = await mountTab()
  await action(w, 'geo-submit').trigger('click')
  expect(saveGeoRule).toHaveBeenCalledWith({ id: 'r1', mode: '1', countries: 'TW,JP' })
  expect(action(w, 'geo-submit').attributes('disabled')).toBeDefined()
  resolve()
  await flushPromises()
  expect(action(w, 'geo-submit').attributes('disabled')).toBeUndefined()

  vi.mocked(fetchGeoRule).mockResolvedValue(null)
  const fresh = await mountTab()
  await fresh.get('input[type=radio][value="1"]').setValue(true)
  await action(fresh, 'geo-submit').trigger('click')
  expect(saveGeoRule).toHaveBeenLastCalledWith({ id: '', mode: '1', countries: '' })
})

it('submit success shows saved and reloads detail keeping search', async () => {
  const w = await mountTab()
  await search(w, 'japan')
  vi.mocked(fetchGeoRule).mockResolvedValue(rule({ countries: 'KR', mode: 0 }))
  await action(w, 'geo-submit').trigger('click')
  await flushPromises()
  expect(message.success).toHaveBeenCalledWith('geoStr.saved')
  expect(fetchGeoRule).toHaveBeenCalledTimes(2)
  expect(badges(w)).toEqual(['KR ×'])
  expect(w.get<HTMLInputElement>('input[type=radio][value="0"]').element.checked).toBe(true)
  expect((w.get('#geo-search').element as HTMLInputElement).value).toBe('japan')
  expect(headers(w)).toHaveLength(1)
})

it('submit success then detail reload failure shows only saved like legacy', async () => {
  const w = await mountTab()
  const before = badges(w)
  vi.mocked(fetchGeoRule).mockRejectedValue(new ApiError('', 500))
  await action(w, 'geo-submit').trigger('click')
  await flushPromises()
  expect(message.success).toHaveBeenCalledWith('geoStr.saved')
  expect(message.error).not.toHaveBeenCalled()
  expect(fetchGeoRule).toHaveBeenCalledTimes(2)
  expect(badges(w)).toEqual(before)
  expect(w.text()).not.toContain('commonStr.errorInfo')
  expect(action(w, 'geo-submit').attributes('disabled')).toBeUndefined()
})

it('submit success false shows msg', async () => {
  vi.mocked(saveGeoRule).mockRejectedValue(new ApiError('m<b>'))
  const w = await mountTab()
  await action(w, 'geo-submit').trigger('click')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('m<b>')
  expect(message.success).not.toHaveBeenCalled()
  expect(fetchGeoRule).toHaveBeenCalledTimes(1)
  expect(action(w, 'geo-submit').attributes('disabled')).toBeUndefined()
})

it('submit http error notifies', async () => {
  vi.mocked(saveGeoRule).mockRejectedValue(new ApiError('', 500))
  const w = await mountTab()
  await action(w, 'geo-submit').trigger('click')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
})

it('clear all is local only', async () => {
  const w = await mountTab()
  await action(w, 'geo-clear').trigger('click')
  await flushPromises()
  expect(badges(w)).toEqual([])
  expect(w.get('.geo-selected-box').text()).toBe('--')
  expect(saveGeoRule).not.toHaveBeenCalled()
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('restricted disables inputs hides actions', async () => {
  const w = await mountTab(false)
  for (const r of w.findAll<HTMLInputElement>('input[type=radio]')) expect(r.element.disabled).toBe(true)
  for (const name of ['select-all', 'geo-submit', 'geo-clear']) expect(action(w, name).exists()).toBe(false)
  expect(w.findAll('.geo-selected')).toHaveLength(0)
  expect(w.get('.geo-selected-box').findAll('.ant-tag').map((tag) => tag.text())).toEqual(['TW', 'JP'])
  expect(w.get('.geo-selected-box').text()).not.toContain('×')
  await expand(w, 'asia')
  expect(activeItems(w)).toEqual(['geoStr.asia'])
  const boxes = w.findAll<HTMLInputElement>('input[type=checkbox]')
  expect(boxes).toHaveLength(51)
  for (const b of boxes) expect(b.element.disabled).toBe(true)
  await search(w, 'japan')
  expect(w.findAll('label.geo-country').map((l) => l.text())).toEqual(['JP 日本'])
})

it('labels are literal', async () => {
  vi.mocked(fetchCountries).mockResolvedValue([{ key: 'asia', countries: [{ code: 'X1', nameZh: '<i>x</i>', nameEn: 'X' }] }])
  vi.mocked(fetchGeoRule).mockResolvedValue(rule({ countries: 'X1' }))
  const w = await mountTab()
  await expand(w, 'asia')
  expect(w.get('label.geo-country').text()).toBe('X1 <i>x</i>')
  expect(w.find('i').exists()).toBe(false)
})
