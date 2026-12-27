import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { fetchCanWrite } from '../../shared/role'
import * as api from './api'
import type { HttpPageData } from './types'
import HttpPage from './HttpPage.vue'
import MapSection from './MapSection.vue'
import ParamFormModal from './ParamFormModal.vue'
import ParamPanelModal from './ParamPanelModal.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import OrderButtons from '../../shared/components/OrderButtons.vue'
import { Collapse } from 'ant-design-vue'

vi.mock('./api')
vi.mock('../../shared/loadFailure')
vi.mock('../../shared/role')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fetchCanWrite).mockResolvedValue(true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
function data(): HttpPageData {
  return {
    groups: ['base', 'geoip'].map((groupName) => ({
      groupName,
      displayName: groupName,
      description: 'description',
      moduleNote: groupName === 'geoip' ? 'module' : null,
      items: [1, 2].map((i) => ({
        id: groupName + i,
        name: '<b>x</b>',
        value: '<script>window.__x=1</script>',
        enable: i === 1,
      })),
    })),
    maps: [],
    lockedGroups: ['base'],
    mutexGroups: ['geoip'],
    missingRequiredModules: ['geoip'],
    isLinux: true,
  }
}

async function show(page = data()) {
  vi.mocked(api.fetchPageData).mockResolvedValue(page)
  const w = mount(HttpPage, {
    global: {
      stubs: {
        PreviewModal: true,
        BlockEditorModal: true,
        ParamFormModal: true,
        GuideModal: true,
        ParamPanelModal: true,
      },
    },
  })
  await flushPromises()
  return w
}
it('toolbar has four buttons and no batch template blacklist', async () => {
  const w = await show()
  expect(w.findAll('.spa-toolbar button').map((b) => b.attributes('data-action'))).toEqual([
    'add',
    'guide',
    'panel',
    'preview',
  ])
  expect(w.text()).not.toMatch(/batchInput|templateStr|delAll|denyAllow/)
})
it('groups order title count note desc', async () => {
  const w = await show()
  expect(w.findAll('.ant-collapse-header').map((e) => e.text())).toEqual([
    expect.stringMatching(/base.*2.*description/),
    expect.stringMatching(/geoip.*2.*module.*description/),
  ])
})
it('all groups expanded and each collapses alone', async () => {
  const w = await show()
  expect(w.getComponent(Collapse).props('activeKey')).toEqual(['base', 'geoip'])
  await w.get('.ant-collapse-header').trigger('click')
  expect(w.getComponent(Collapse).props('activeKey')).toEqual(['geoip'])
})
it('no checkboxes in tables', async () => {
  expect((await show()).find('table input[type=checkbox]').exists()).toBe(false)
})
it('name and value literal', async () => {
  const row = (await show()).get('tr[data-http-id=base1]')
  expect(row.text()).toContain('<b>x</b>')
  expect(row.text()).toContain('<script>window.__x=1</script>')
  expect(row.find('script').exists()).toBe(false)
})
it('param switch sends setEnable', async () => {
  const w = await show()
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(api.setEnable).toHaveBeenCalledWith('base1', false)
  expect(api.fetchPageData).toHaveBeenCalledTimes(2)
})
it.each([new ApiError('m'), new TypeError()])('param switch failure reverts %s', async (err) => {
  vi.mocked(api.setEnable).mockRejectedValueOnce(err)
  const w = await show()
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(w.get('[role=switch]').attributes('aria-checked')).toBe('true')
  expect(message.error).toHaveBeenCalledWith(err.message || 'commonStr.errorInfo')
})
it('switch texts open close', async () => {
  const w = await show()
  expect(w.text()).toContain('commonStr.open')
  expect(w.text()).toContain('commonStr.close')
})
it('delete confirm uses commonStr.confirmDel and reloads without page reload', async () => {
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  const w = await show()
  await w.get('[data-action=del]').trigger('click')
  const confirm = vi.mocked(Modal.confirm).mock.calls[0][0]
  expect(confirm.content).toBe('commonStr.confirmDel')
  await confirm.onOk!()
  expect(api.removeHttp).toHaveBeenCalledWith('base1')
  expect(api.fetchPageData).toHaveBeenCalledTimes(2)
})
it('order buttons use upCount -1', async () => {
  expect((await show()).getComponent(OrderButtons).props('upCount')).toBe(-1)
})
it('preview opens type http', async () => {
  const w = await show()
  await w.get('[data-action=preview]').trigger('click')
  expect(w.getComponent(PreviewModal).props()).toMatchObject({ type: 'http', open: true })
  expect(w.getComponent(PreviewModal).props('subtitle')).toBeUndefined()
})
function fakeLocation() {
  const replace = vi.fn()
  vi.stubGlobal(
    'window',
    Object.create(window, { location: { value: { pathname: '/adminPage/http', search: '', replace } } }),
  )
  return replace
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
it('pageData 404 on a remote node shows node outdated', async () => {
  const replace = fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const w = await show()
  expect(w.get('.ant-alert-error').text()).toContain('OUTDATED')
  expect(w.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(w.text()).not.toContain('spaStr.loadFailed')
  expect(replace).not.toHaveBeenCalled()
  expect(api.fetchPageData).toHaveBeenCalledTimes(1)
  await w.get('.ant-alert-error button').trigger('click')
  await flushPromises()
  expect(api.fetchPageData).toHaveBeenCalledTimes(2)
  expect(w.text()).not.toContain('OUTDATED')
  expect(w.find('.group-count').exists()).toBe(true)
})
it('pageData 404 on local shows load error', async () => {
  const replace = fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue(null)
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const w = await show()
  expect(w.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(w.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(replace).not.toHaveBeenCalled()
})
it('404 overtaken while asking the node shows no notice', async () => {
  const asked = deferred<string | null>()
  vi.mocked(nodeOutdatedMessage).mockReturnValueOnce(asked.promise)
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const w = await show()
  w.getComponent(ParamFormModal).vm.$emit('saved')
  await flushPromises()
  asked.resolve('OUTDATED')
  await flushPromises()
  expect(nodeOutdatedMessage).toHaveBeenCalledTimes(1)
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(w.find('.group-count').exists()).toBe(true)
})
it('plain failure after node outdated shows load error', async () => {
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(api.fetchPageData)
    .mockRejectedValueOnce(new ApiError('', 404))
    .mockRejectedValueOnce(new ApiError('', 500))
  const w = await show()
  expect(w.get('.ant-alert-error').text()).toContain('OUTDATED')
  await w.get('.ant-alert-error button').trigger('click')
  await flushPromises()
  expect(w.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(w.text()).not.toContain('OUTDATED')
})
it('pageData 500 shows load error and reload recovers', async () => {
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 500))
  const w = await show()
  expect(w.text()).toContain('spaStr.loadFailed')
  await w.get('.ant-alert button').trigger('click')
  await flushPromises()
  expect(w.find('.group-count').exists()).toBe(true)
})
it('panel saved reloads pageData', async () => {
  const w = await show()
  await w.get('[data-action=panel]').trigger('click')
  w.getComponent(ParamPanelModal).vm.$emit('saved')
  expect(api.fetchPageData).toHaveBeenCalledTimes(2)
})

it.each(['param', 'map'])('keeps %s switch pending until the next snapshot arrives', async (kind) => {
  const initial = data()
  initial.maps.push({ id: 'm', header: 'map a b', body: '', enable: true, legacy: false })
  let refresh!: (page: HttpPageData) => void
  vi.mocked(api.fetchPageData)
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        refresh = resolve
      }),
    )
  const w = await show()
  const selector = (kind === 'param' ? '[data-http-id=geoip1]' : '[data-map-id=m]') + ' [role=switch]'
  const panel = w.get<HTMLButtonElement>('[data-action=panel]')
  await w.get(selector).trigger('click')
  await flushPromises()
  expect(api.fetchPageData).toHaveBeenCalledTimes(2)
  expect(w.get(selector).attributes('aria-checked')).toBe('false')
  expect(w.get<HTMLButtonElement>(selector).element.disabled).toBe(true)
  expect(panel.element.disabled).toBe(true)
  const next = structuredClone(initial)
  if (kind === 'param') next.groups[1].items[0].enable = false
  else next.maps[0].enable = false
  refresh(next)
  await flushPromises()
  expect(w.get(selector).attributes('aria-checked')).toBe('false')
  expect(w.get<HTMLButtonElement>(selector).element.disabled).toBe(false)
  expect(panel.element.disabled).toBe(false)
  await panel.trigger('click')
  expect(w.getComponent(ParamPanelModal).props('data')).toEqual(next)
})

type Page = Awaited<ReturnType<typeof show>>
function withMap() {
  const page = data()
  page.maps.push({ id: 'm', header: 'map a b', body: 'c d;', enable: true, legacy: false })
  return page
}
function toolbar(w: Page) {
  return w.findAll('.spa-toolbar [data-action]').map((el) => el.attributes('data-action'))
}
/** 四個參數列各自的編輯、刪除、排序數量，以及全部開關（含一列 map）的停用狀態 */
function rowControls(w: Page) {
  return {
    edit: w.findAll('[data-action=edit]').length,
    del: w.findAll('[data-action=del]').length,
    order: w.findAllComponents(OrderButtons).length,
    switches: w.findAll<HTMLButtonElement>('[role=switch]').map((el) => el.element.disabled),
  }
}
function writeProps(w: Page) {
  return [w.getComponent(MapSection).props('canWrite'), w.getComponent(ParamPanelModal).props('canWrite')]
}
function expectReadOnly(w: Page) {
  expect(toolbar(w)).toEqual(['panel', 'preview'])
  expect(rowControls(w)).toEqual({ edit: 0, del: 0, order: 0, switches: Array(5).fill(true) })
  expect(writeProps(w)).toEqual([false, false])
  expect(w.findAll('.ant-collapse-header')).toHaveLength(2)
  expect(w.findAll('tr[data-http-id]')).toHaveLength(4)
  expect(w.get('tr[data-http-id=base1]').text()).toContain('<b>x</b>')
  expect(w.text()).not.toContain('spaStr.loadFailed')
}
function expectWritable(w: Page) {
  expect(toolbar(w)).toEqual(['add', 'guide', 'panel', 'preview'])
  expect(rowControls(w)).toEqual({ edit: 4, del: 4, order: 4, switches: Array(5).fill(false) })
  expect(writeProps(w)).toEqual([true, true])
  expect(w.find('.conf-readonly').exists()).toBe(false)
}
it('super admin sees every control', async () => {
  expectWritable(await show(withMap()))
})
it('limited is read only', async () => {
  vi.mocked(fetchCanWrite).mockResolvedValue(false)
  const w = await show(withMap())
  expect(w.get('.conf-readonly').text()).toBe('spaStr.readOnlyConf')
  expectReadOnly(w)
})
it('role failure is read only', async () => {
  vi.mocked(fetchCanWrite).mockRejectedValue(new Error())
  const w = await show(withMap())
  expect(w.get('.conf-readonly').text()).toBe('spaStr.readOnlyConf')
  expectReadOnly(w)
})
it('no write control while role is pending', async () => {
  let settle!: (canWrite: boolean) => void
  vi.mocked(fetchCanWrite).mockReturnValue(
    new Promise((resolve) => {
      settle = resolve
    }),
  )
  const w = await show(withMap())
  expectReadOnly(w)
  expect(w.find('.conf-readonly').exists()).toBe(false)
  settle(true)
  await flushPromises()
  expectWritable(w)
})

// jsdom 不排版，寫在 <style> 的數值直接讀原始檔（工作目錄是 frontend）
const source = readFileSync(resolve(process.cwd(), 'src/pages/http/HttpPage.vue'), 'utf8')
it('param row actions are four icon buttons', async () => {
  const w = await show(withMap())
  for (const cell of w.findAll('tr[data-http-id] .actions')) {
    const buttons = cell.findAll('button')
    expect(buttons.map((b) => b.attributes('aria-label'))).toEqual(
      ['edit', 'del', 'up', 'down'].map((key) => 'commonStr.' + key),
    )
    expect(buttons.map((b) => b.text())).toEqual(['', '', '', ''])
    expect(buttons.map((b) => b.get('.anticon').classes()[1])).toEqual(
      ['edit', 'delete', 'arrow-up', 'arrow-down'].map((name) => 'anticon-' + name),
    )
    expect(buttons.map((b) => b.classes().includes('ant-btn-dangerous'))).toEqual([false, true, false, false])
    expect(buttons.some((b) => b.attributes('title') !== undefined)).toBe(false)
  }
  expect(w.findAll('tr[data-http-id] .actions')).toHaveLength(4)
  expect(source).toMatch(/\.actions \{[^}]*flex-wrap: nowrap;[^}]*gap: 4px;/)
})
it('param table actions 156 map table 240', async () => {
  const w = await show(withMap())
  const last = (row: string) => {
    const table = w.findAll('table').find((el) => el.find(row).exists())!
    return [
      table.findAll('colgroup col').at(-1)!.attributes('style'),
      table.get(row).findAll('td').at(-1)!.attributes('style') ?? '',
    ]
  }
  expect(last('tr[data-http-id=base1]')).toEqual(['width: 156px;', expect.stringContaining('padding-inline: 12px')])
  expect(last('tr[data-map-id=m]')).toEqual(['width: 240px;', expect.not.stringContaining('padding')])
  // map 表照舊是文字按鈕
  expect(w.findAll('tr[data-map-id=m] td button:not([role=switch])').map((b) => b.text())).toEqual([
    'commonStr.edit',
    'commonStr.del',
  ])
})

it('http order buttons never disable', async () => {
  const send = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => new Response(JSON.stringify({ success: true, status: '200', obj: null })),
  )
  vi.stubGlobal('fetch', send)
  const w = await show(withMap())
  const order = w
    .findAll('tr[data-http-id]')
    .map((row) => ['up', 'down'].map((key) => row.get<HTMLButtonElement>(`[aria-label="commonStr.${key}"]`)))
  expect(order.map((pair) => pair.map((b) => b.element.disabled))).toEqual(Array(4).fill([false, false]))
  // 第 1 組第 1 列的上移照舊送出
  await order[0][0].trigger('click')
  await flushPromises()
  expect(send.mock.calls.map(([url, init]) => [url, String(init?.body)])).toEqual([
    ['/adminPage/http/setOrder', 'id=base1&count=-1'],
  ])
})
