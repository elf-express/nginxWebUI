import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import LocationSummary from './LocationSummary.vue'
import type { ServerRow } from './types'

enableAutoUnmount(afterEach)

function show(count = 1, extra: Partial<ServerRow> = {}, props: { readonly?: boolean } = {}) {
  const row: ServerRow = {
    id: 's1', proxyType: 0, enable: true, listenValid: true, locationCount: count,
    locations: Array.from({ length: count }, (_, i) => ({ id: 'l' + i, type: 3, path: '/' + i })),
    ...extra,
  }
  return mount(LocationSummary, { props: { row, ...props } })
}

it('renders path target and descr as text', () => {
  const path = '<img src=x onerror=window.__x=1>'
  const item = show(1, { locations: [{ id: 'x', type: 2, path, upstreamName: '<b>u</b>', descr: '<b>d</b>' }] })
    .get('[data-location-id="x"]')
  expect(item.find('img, b').exists()).toBe(false)
  expect(item.get('.path').text()).toBe(path)
  expect(item.get('.value').text()).toBe('http://<b>u</b>')
  expect(item.get('button').text()).toBe('<b>d</b>')
})

it('descr button falls back to commonStr.descr', () => {
  const wrapper = show()
  expect(wrapper.get('button').text()).toBe('commonStr.descr')
  expect(wrapper.find('.value').exists()).toBe(false)
})

it('folds when locationCount over five', async () => {
  const wrapper = show(6)
  expect(wrapper.findAll('.location-item')).toHaveLength(5)
  await wrapper.get('[data-action="show-all"]').trigger('click')
  expect(wrapper.findAll('.location-item')).toHaveLength(6)
  expect(wrapper.find('[data-action="show-all"]').exists()).toBe(false)
})

it('five does not fold', () => {
  const wrapper = show(5)
  expect(wrapper.findAll('.location-item')).toHaveLength(5)
  expect(wrapper.find('[data-action="show-all"]').exists()).toBe(false)
})

it('tcp shows server and upstream name', () => {
  for (const proxyType of [1, 2] as const) {
    expect(show(0, { proxyType, upstreamName: 'up' }).text()).toBe('serverStr.server: up')
  }
})

it('descr click emits editDescr with location id', async () => {
  const wrapper = show()
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('editDescr')).toEqual([['l0']])
})

it('readonly renders descr as text without a button', () => {
  const item = show(1, { locations: [{ id: 'x', type: 0, path: '/p', value: 'http://v', descr: '<b>d</b>' }] }, { readonly: true })
    .get('[data-location-id="x"]')
  expect(item.find('button').exists()).toBe(false)
  expect(item.find('b').exists()).toBe(false)
  expect(item.text()).toContain('<b>d</b>')
  expect(item.get('.path').text()).toBe('/p')
  expect(item.get('.value').text()).toBe('http://v')
})
