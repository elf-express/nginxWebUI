import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { post } from '../http'
import { setMessages, t } from '../i18n'
import { notifyError } from '../notify'
import DescrModal from './DescrModal.vue'

vi.mock('../http', async importOriginal => ({ ...await importOriginal<typeof import('../http')>(), post: vi.fn() }))
vi.mock('../notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.clearAllMocks()
  setMessages({ 'commonStr.ok': '&nbsp;&nbsp;OK&nbsp;&nbsp;', 'commonStr.submit': 'Submit', 'commonStr.close': 'Close', 'commonStr.descr': 'Description' })
})

const area = () => document.querySelector<HTMLTextAreaElement>('.ant-modal textarea')!
const primary = () => document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!

it('loads then saves description', async () => {
  vi.mocked(post).mockResolvedValueOnce('a').mockResolvedValueOnce(undefined)
  const wrapper = mount(DescrModal, { props: { open: true, endpoint: '/adminPage/www', id: '5' } })
  await flushPromises()
  expect(post).toHaveBeenCalledWith('/adminPage/www/getDescr', { id: '5' })
  expect(area().value).toBe('a')
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('Description')
  area().value = 'a\nb'
  area().dispatchEvent(new Event('input'))
  await flushPromises()
  primary().click()
  await flushPromises()
  expect(post).toHaveBeenLastCalledWith('/adminPage/www/editDescr', { id: '5', descr: 'a\nb' })
  expect(wrapper.emitted('saved')).toEqual([['a\nb']])
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('null description loads as empty and custom title', async () => {
  vi.mocked(post).mockResolvedValueOnce(null)
  mount(DescrModal, { props: { open: true, endpoint: '/adminPage/upstream', id: '1', titleKey: 'commonStr.close' } })
  await flushPromises()
  expect(area().value).toBe('')
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('Close')
})

it('save failure notifies and stays open', async () => {
  const err = new Error('x')
  vi.mocked(post).mockResolvedValueOnce('a').mockRejectedValueOnce(err)
  const wrapper = mount(DescrModal, { props: { open: true, endpoint: '/adminPage/www', id: '5' } })
  await flushPromises()
  primary().click()
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(err)
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
})

it('load failure closes', async () => {
  const err = new Error('x')
  vi.mocked(post).mockRejectedValueOnce(err)
  const wrapper = mount(DescrModal, { props: { open: true, endpoint: '/adminPage/www', id: '5' } })
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(err)
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('footer shows ok not submit', async () => {
  vi.mocked(post).mockResolvedValueOnce('a')
  const wrapper = mount(DescrModal, { props: { open: true, endpoint: '/adminPage/www', id: '5' } })
  await flushPromises()
  expect(primary().textContent!.trim()).toBe(t('commonStr.ok').replaceAll('&nbsp;', '').trim())
  expect(primary().textContent!.trim()).not.toBe(t('commonStr.submit'))
  const close = Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')).find(b => b.textContent!.trim() === 'Close')!
  close.click()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('custom actions read and write location descr', async () => {
  vi.mocked(post).mockResolvedValueOnce('location').mockResolvedValueOnce(undefined)
  mount(DescrModal, { props: {
    open: true, endpoint: '/adminPage/server', id: '7',
    readAction: 'getLocationDescr', writeAction: 'setLocationDescr',
  } })
  await flushPromises()
  expect(area().value).toBe('location')
  primary().click()
  await flushPromises()
  expect(vi.mocked(post).mock.calls).toEqual([
    ['/adminPage/server/getLocationDescr', { id: '7' }],
    ['/adminPage/server/setLocationDescr', { id: '7', descr: 'location' }],
  ])
})

it('waitForRead prevents editing or saving an empty description during a slow read', async () => {
  let finish!: (value: string) => void
  vi.mocked(post).mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(undefined)
  const wrapper = mount(DescrModal, {
    props: { open: true, endpoint: '/adminPage/server', id: '7', waitForRead: true },
  })
  await flushPromises()
  expect(area().disabled).toBe(true)
  const dialog = wrapper.getComponent({ name: 'OkModal' })
  expect(dialog.props('submitting')).toBe(true)
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(post).toHaveBeenCalledTimes(1)
  expect(wrapper.emitted('close')).toBeUndefined()
  finish('original')
  await flushPromises()
  expect(area().disabled).toBe(false)
  expect(area().value).toBe('original')
  expect(dialog.props('submitting')).toBe(false)
  primary().click()
  await flushPromises()
  expect(post).toHaveBeenLastCalledWith('/adminPage/server/editDescr', { id: '7', descr: 'original' })
})

it('keeps the default editor enabled during a pending read', async () => {
  vi.mocked(post).mockReturnValueOnce(new Promise(() => {}))
  const wrapper = mount(DescrModal, { props: { open: true, endpoint: '/adminPage/www', id: '7' } })
  await flushPromises()
  expect(area().disabled).toBe(false)
  expect(wrapper.getComponent({ name: 'OkModal' }).props('submitting')).toBe(false)
})

it.each(['resolve', 'reject'])('an old read cannot unlock or close a reopened editor on %s', async outcome => {
  let settleOld!: () => void
  let finishNew!: (value: string) => void
  vi.mocked(post)
    .mockReturnValueOnce(new Promise((resolve, reject) => {
      settleOld = () => outcome === 'resolve' ? resolve('old') : reject(new Error('stale'))
    }))
    .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve }))
  const wrapper = mount(DescrModal, {
    props: { open: true, endpoint: '/adminPage/server', id: '7', waitForRead: true },
  })
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true, id: '8' })
  settleOld()
  await flushPromises()
  expect(area().disabled).toBe(true)
  expect(area().value).toBe('')
  expect(wrapper.emitted('close')).toBeUndefined()
  expect(notifyError).not.toHaveBeenCalled()
  finishNew('new')
  await flushPromises()
  expect(area().value).toBe('new')
  expect(area().disabled).toBe(false)
})
