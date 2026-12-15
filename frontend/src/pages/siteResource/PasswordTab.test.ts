import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchPageData, fetchPassword, removePasswords, savePassword, type PasswordRow } from './api'
import SiteResourcePage from './SiteResourcePage.vue'

vi.mock('./api', () => ({
  fetchPageData: vi.fn(),
  fetchPassword: vi.fn(),
  removePasswords: vi.fn(),
  savePassword: vi.fn(),
  cleanWww: vi.fn(),
  removeWww: vi.fn(),
  fetchWww: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)

const pwd = (id: string): PasswordRow => ({ id, name: `n-${id}`, descr: `d-${id}`, path: `/home/password/n-${id}` })

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(fetchPageData).mockResolvedValue({ www: [], authFiles: { records: [pwd('a'), pwd('b')], count: 2, curr: 1, limit: 10 } })
  vi.mocked(removePasswords).mockResolvedValue()
  vi.mocked(savePassword).mockResolvedValue()
  vi.mocked(fetchPassword).mockResolvedValue({ ...pwd('a'), pass: 'secret' })
  history.replaceState(null, '', '/adminPage/siteResource#password')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function mountPage() {
  const page = mount(SiteResourcePage, { attachTo: document.body })
  await flushPromises()
  return page
}
type Page = Awaited<ReturnType<typeof mountPage>>
const pane = (page: Page) => page.get('.password-tab')
const rows = (page: Page) => pane(page).findAll('tbody tr.ant-table-row')
const button = (scope: Pick<ReturnType<Page['get']>, 'findAll'>, label: string) => scope.findAll('button').find(b => b.text() === label)!
const lastConfirm = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const footer = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')].find(b => b.textContent?.includes(label))!

it('opens password tab from hash and switching tab rewrites hash only', async () => {
  const page = await mountPage()
  expect(page.get('.ant-tabs-tab-active').text()).toBe('menuStr.password')
  expect(fetchPageData).toHaveBeenCalledTimes(1)
  expect(pane(page).findAll('thead th').map(th => th.text()).slice(1)).toEqual(['passwordStr.name', 'passwordStr.descr', 'passwordStr.path', 'commonStr.operation'])
  expect(rows(page)[0].findAll('td').map(td => td.text()).slice(1, 4)).toEqual(['n-a', 'd-a', '/home/password/n-a'])
  await page.findAll('.ant-tabs-tab')[0].trigger('click')
  await flushPromises()
  expect(location.hash).toBe('#www')
  expect(location.pathname).toBe('/adminPage/siteResource')
  expect(fetchPageData).toHaveBeenCalledTimes(1)
})

it('delete uses afterRemove and batch delete checks selection', async () => {
  const page = await mountPage()
  await button(rows(page)[0], 'commonStr.del').trigger('click')
  await lastConfirm().onOk!()
  expect(removePasswords).toHaveBeenLastCalledWith(['a'])
  expect(fetchPageData).toHaveBeenLastCalledWith({ curr: 1, limit: 10 })

  await button(pane(page), 'commonStr.delAll').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  await rows(page)[1].get('input[type=checkbox]').setValue(true)
  const error = new Error('x')
  vi.mocked(removePasswords).mockRejectedValueOnce(error)
  await button(pane(page), 'commonStr.delAll').trigger('click')
  await lastConfirm().onOk!()
  expect(removePasswords).toHaveBeenLastCalledWith(['b'])
  expect(notifyError).toHaveBeenCalledWith(error, 'commonStr.requestFailed')
})

it('add validates and saves, edit loads plaintext pass', async () => {
  const page = await mountPage()
  await button(pane(page), 'commonStr.add').trigger('click')
  await flushPromises()
  expect($('.ant-modal-title')!.textContent).toBe('commonStr.add')
  const pass = $<HTMLInputElement>('#password-pass')!
  expect(pass.type).toBe('password')
  expect(pass.getAttribute('autocomplete')).toBe('new-password')
  footer('commonStr.submit').click()
  await flushPromises()
  expect(message.warning).toHaveBeenCalledWith('passwordStr.notFill')
  const name = $<HTMLInputElement>('#password-name')!
  name.value = 'alice'
  name.dispatchEvent(new Event('input'))
  pass.value = 'pw'
  pass.dispatchEvent(new Event('input'))
  footer('commonStr.submit').click()
  await flushPromises()
  expect(savePassword).toHaveBeenCalledWith({ id: '', name: 'alice', pass: 'pw', descr: '' })
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  expect($('#password-name')).toBeNull()

  await button(rows(page)[0], 'commonStr.edit').trigger('click')
  await flushPromises()
  expect(fetchPassword).toHaveBeenCalledWith('a')
  expect($('.ant-modal-title')!.textContent).toBe('commonStr.edit')
  expect($<HTMLInputElement>('#password-name')!.value).toBe('n-a')
  expect($<HTMLInputElement>('#password-pass')!.value).toBe('secret')
  expect($<HTMLInputElement>('#password-descr')!.value).toBe('d-a')
  const error = new Error('dup')
  vi.mocked(savePassword).mockRejectedValueOnce(error)
  footer('commonStr.submit').click()
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(error)
  footer('commonStr.close').click()
  await flushPromises()
  expect($('#password-name')).toBeNull()

  vi.mocked(fetchPassword).mockRejectedValueOnce(error)
  await button(rows(page)[0], 'commonStr.edit').trigger('click')
  await flushPromises()
  expect($('#password-name')).toBeNull()
})
