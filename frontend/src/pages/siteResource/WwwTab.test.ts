import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { Modal, message } from 'ant-design-vue'
import { copyText } from '../../shared/clipboard'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { cleanWww, fetchPageData, removeWww, type WwwRow } from './api'
import SiteResourcePage from './SiteResourcePage.vue'

vi.mock('./api', () => ({
  fetchPageData: vi.fn(),
  cleanWww: vi.fn(),
  removeWww: vi.fn(),
  fetchWww: vi.fn(),
  removePasswords: vi.fn(),
  fetchPassword: vi.fn(),
}))
vi.mock('../../shared/clipboard', () => ({ copyText: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)

const DescrStub = defineComponent({
  name: 'DescrModal',
  props: { open: Boolean, endpoint: String, id: String },
  emits: ['saved', 'close'],
  template: '<div class="descr-stub" />',
})

const rows = (): WwwRow[] => [
  { id: 'a', dir: "/srv/it's", descr: '<b>x</b>' },
  { id: 'b', dir: '/srv/b', descr: null },
]

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.mocked(fetchPageData).mockResolvedValue({ www: rows(), authFiles: { records: [], count: 0, curr: 1, limit: 10 } })
  vi.mocked(cleanWww).mockResolvedValue()
  vi.mocked(removeWww).mockResolvedValue()
  vi.mocked(copyText).mockResolvedValue()
  history.replaceState(null, '', '/adminPage/siteResource')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountPage() {
  const page = mount(SiteResourcePage, { global: { stubs: { DescrModal: DescrStub, WwwFormModal: true, PasswordFormModal: true } } })
  await flushPromises()
  return page
}

type Page = Awaited<ReturnType<typeof mountPage>>
const wwwPane = (page: Page) => page.get('.www-tab')
const bodyRows = (page: Page) => wwwPane(page).findAll('tbody tr.ant-table-row')
const button = (scope: Pick<ReturnType<Page['get']>, 'findAll'>, label: string) => scope.findAll('button').find(b => b.text() === label)!
const lastConfirm = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]

it('path and descr rendered as text', async () => {
  const page = await mountPage()
  expect(page.get('h1').text()).toBe('menuStr.siteResource')
  const cells = bodyRows(page)[0].findAll('td')
  expect(cells[1].text()).toContain("/srv/it's")
  expect(cells[2].text()).toBe('<b>x</b>')
  expect(wwwPane(page).find('b').exists()).toBe(false)
  expect(bodyRows(page)[1].findAll('td')[2].text()).toBe('commonStr.edit')
})

it('copy uses copyText with exact path', async () => {
  const page = await mountPage()
  await button(bodyRows(page)[0], 'commonStr.copy').trigger('click')
  await flushPromises()
  expect(copyText).toHaveBeenCalledWith("/srv/it's")
  expect(message.success).toHaveBeenCalledWith('wwwStr.cpoySuccess')

  const error = new Error('denied')
  vi.mocked(copyText).mockRejectedValueOnce(error)
  await button(bodyRows(page)[1], 'commonStr.copy').trigger('click')
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(error)
})

it('batch delete without selection warns', async () => {
  const page = await mountPage()
  await button(wwwPane(page), 'commonStr.delAll').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()

  await bodyRows(page)[1].get('input[type=checkbox]').setValue(true)
  await button(wwwPane(page), 'commonStr.delAll').trigger('click')
  await lastConfirm().onOk!()
  expect(removeWww).toHaveBeenCalledWith(['b'])
  expect(fetchPageData).toHaveBeenCalledTimes(2)

  const error = new Error('x')
  vi.mocked(removeWww).mockRejectedValueOnce(error)
  await bodyRows(page)[0].get('input[type=checkbox]').setValue(true)
  await button(wwwPane(page), 'commonStr.delAll').trigger('click')
  await lastConfirm().onOk!()
  expect(notifyError).toHaveBeenCalledWith(error, 'commonStr.requestFailed')
})

it('clean asks confirm and does not reload', async () => {
  setMessages({ 'wwwStr.clean': 'Clear folder' })
  const page = await mountPage()
  await button(bodyRows(page)[0], 'Clear folder').trigger('click')
  expect(lastConfirm().content).toBe('Clear folder')
  expect(cleanWww).not.toHaveBeenCalled()
  await lastConfirm().onOk!()
  expect(cleanWww).toHaveBeenCalledWith('a')
  expect(message.success).toHaveBeenCalledWith('wwwStr.cleanSuccess')
  expect(fetchPageData).toHaveBeenCalledTimes(1)
})

it('descr saved updates only that row', async () => {
  const page = await mountPage()
  await button(bodyRows(page)[1], 'commonStr.edit').trigger('click')
  const descr = page.getComponent(DescrStub)
  expect(descr.props()).toMatchObject({ open: true, endpoint: '/adminPage/www', id: 'b' })
  descr.vm.$emit('saved', 'a\nb')
  descr.vm.$emit('close')
  await flushPromises()
  const cell = bodyRows(page)[1].findAll('td')[2]
  expect(cell.get('.www-descr').text()).toBe('a\nb')
  expect(bodyRows(page)[0].findAll('td')[2].text()).toBe('<b>x</b>')
  expect(fetchPageData).toHaveBeenCalledTimes(1)
  expect(location.hash).not.toBe('#password')
})
