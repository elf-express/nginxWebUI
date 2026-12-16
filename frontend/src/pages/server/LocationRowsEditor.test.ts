import { enableAutoUnmount, mount } from '@vue/test-utils'
import { Checkbox, Select } from 'ant-design-vue'
import { nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import LocationRowsEditor from './LocationRowsEditor.vue'
import FormModal from '../../shared/components/FormModal.vue'
import { newLocationRow, rowFromDetail, type LocationRow } from './locationRows'

enableAutoUnmount(afterEach)
afterEach(() => { vi.unstubAllGlobals() })
function editor(initial = [newLocationRow()]) {
  const rows = ref(initial)
  const page = mount(LocationRowsEditor, {
    props: {
      modelValue: rows.value, upstreamList: [],
      'onUpdate:modelValue': (value: LocationRow[]) => {
        rows.value = value
        void page.setProps({ modelValue: rows.value })
      },
    },
    global: { stubs: { ServerFilePicker: true, BatchInputModal: true, TemplatePicker: true,
      FormModal: { template: '<div><slot/></div>' } } },
  })
  const selects = () => page.findAllComponents(Select)
  const options = (index: number) => selects()[index].props('options')!.map(o => o.label)
  const action = (index: number, label: string) => page.findAll('tbody tr')[index]
    .findAll('button').find(b => b.text() === 'commonStr.' + label)!.trigger('click')
  return { rows, page, selects, options, action }
}

it('header columns and add button', async () => {
  const { page, rows } = editor([])
  expect(page.findAll('th').map(th => th.text())).toEqual([
    'serverStr.status', 'serverStr.listenPath', 'serverStr.proxyType', 'serverStr.proxyTarget', 'commonStr.operation',
  ])
  const add = page.get('[data-action=add-location]')
  expect(add.text()).toBe('serverStr.addLocation')
  await add.trigger('click')
  expect(page.findAll('[data-location-row]')).toHaveLength(1)
  expect(rows.value).toEqual([{ ...newLocationRow(), key: expect.any(String) }])
})
it('type options order', () => {
  expect(editor().options(0)).toEqual([0, 1, 2, 4, 3].map(type => 'serverStr.serverType' + type))
})
it('fields per type with placeholders', async () => {
  const { page, selects, options } = editor()
  const placeholders = () => page.findAll('input[placeholder]').map(i => i.attributes('placeholder'))
  async function choose(type: number) {
    selects()[0].vm.$emit('update:value', type)
    await nextTick()
  }
  expect(placeholders()).toEqual(['serverStr.example：http://127.0.0.1:8080'])
  await choose(1)
  expect(options(1)).toEqual(['serverStr.rootModel', 'serverStr.aliasModel'])
  expect(placeholders()).toEqual(['/root/www', 'serverStr.defaultPage'])
  await choose(2)
  expect(options(1)).toEqual(['http', 'https'])
  expect(options(2)).toEqual(['serverStr.noUpstream'])
  expect(placeholders()).toEqual(['serverStr.extPathTips'])
  await choose(4)
  expect(placeholders()).toEqual(['https://www.baidu.com'])
  expect(page.getComponent(Checkbox).props('checked')).toBe(false)
  await choose(3)
  expect(page.findAll('td')[3].element.childElementCount).toBe(0)
})
it('host header options', () => {
  const { page, options } = editor()
  expect(options(1)).toEqual(['$host', '$http_host', '$host:$proxy_port', '$host:$server_port'])
  expect(page.getComponent(Checkbox).props('checked')).toBe(true)
})
it('controls have aria labels', () => {
  const { page } = editor([0, 1, 2, 4, 3].map(type => rowFromDetail({ type })))
  const targets = [
    ['proxyTarget', 'headerAddHost', 'headerAddHost'], ['rootModel', 'proxyTarget', 'defaultPage'],
    ['proxyTarget', 'toUpstream', 'extPathTips', 'headerAddHost', 'headerAddHost'], ['proxyTarget', 'returnPath'], [],
  ]
  page.findAll('tbody tr').forEach((tr, i) => {
    expect(tr.findAll('input, button[role=switch]').map(el => el.attributes('aria-label'))).toEqual([
      'status', 'listenPath', 'proxyType', ...targets[i],
    ].map(key => 'serverStr.' + key))
  })
})
it('file tree button focusable with label', () => {
  const { page } = editor([rowFromDetail({ type: 1 })])
  const button = page.get<HTMLButtonElement>('button[data-action=pick-root]')
  expect(button.attributes('aria-label')).toBe('commonStr.selectPath')
  expect(button.element.tabIndex).toBe(0)
  expect(button.element.disabled).toBe(false)
})
function sample() {
  return ['A', 'B', 'C'].map((path, i) => rowFromDetail({
    path, websocket: i % 2, cros: 1 - i % 2, locationParamJson: JSON.stringify([{ name: path, value: '1' }]),
  }))
}
it('move and delete rows', async () => {
  const { rows, action } = editor(sample())
  await action(0, 'down')
  expect(rows.value.map(r => r.path)).toEqual(['B', 'A', 'C'])
  await action(0, 'del')
  expect(rows.value.map(r => r.path)).toEqual(['A', 'C'])
})
it('row params dialog writes own row', async () => {
  const { rows, page } = editor([newLocationRow(), newLocationRow()])
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const values = ['a', 'b']
  for (const [i, button] of page.findAll('[data-action=location-params]').entries()) {
    await button.trigger('click')
    await page.get('.param-toolbar button').trigger('click')
    await page.get('textarea').setValue(values[i])
    page.getComponent(FormModal).vm.$emit('submit')
    await nextTick()
  }
  expect(rows.value.map(r => JSON.parse(r.paramJson))).toEqual(
    values.map(name => [{ name, value: '', position: 0 }]),
  )
})
it('params follow row after move and delete', async () => {
  const initial = sample()
  const expected = [initial[1], initial[2]].map(row => ({ ...row }))
  const { rows, action } = editor(initial)
  await action(1, 'up')
  await action(1, 'del')
  expect(rows.value).toEqual(expected)
})
it('path rendered as text', () => {
  const path = '/"<img src=x>'
  const { page } = editor([rowFromDetail({ path })])
  expect(page.get<HTMLInputElement>('input[aria-label="serverStr.listenPath"]').element.value).toBe(path)
  expect(page.find('img').exists()).toBe(false)
})

it('deleted upstream stays blank and a replacement can be selected', async () => {
  const { page, selects, rows } = editor([rowFromDetail({ type: 2, upstreamId: 'gone' })])
  await page.setProps({ upstreamList: [{ id: 'new', name: '<img src=x>' }] })
  expect(page.text()).not.toContain('gone')
  expect(selects()[2].props('value')).toBeUndefined()
  selects()[2].vm.$emit('update:value', 'new')
  await nextTick()
  expect(rows.value[0].upstreamId).toBe('new')
  expect(page.text()).toContain('<img src=x>')
  expect(page.find('img').exists()).toBe(false)
})

it('exposes boolean switch state while keeping numeric enable flags', async () => {
  const { page, rows } = editor()
  const toggle = page.get('button[role=switch]')
  expect(toggle.attributes('aria-checked')).toBe('true')
  await toggle.trigger('click')
  expect(rows.value[0].enable).toBe(0)
  expect(toggle.attributes('aria-checked')).toBe('false')
})
