import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Select } from 'ant-design-vue'
import { afterEach, expect, it, vi } from 'vitest'
import { notifyError } from '../../shared/notify'
import FormModal from '../../shared/components/FormModal.vue'
import { fetchCertPaths } from './api'
import CertSelectModal from './CertSelectModal.vue'

vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
vi.mock('./api', () => ({ fetchCertPaths: vi.fn() }))
enableAutoUnmount(afterEach)
function open(certList = [{ id: 'a', domain: 'foo.test' }]) {
  const page = mount(CertSelectModal, { props: { open: true, certList }, global: { stubs: { FormModal: { template: '<div><slot/></div>' } } } })
  return { page, select: page.getComponent(Select), submit: () => page.getComponent(FormModal).vm.$emit('submit') }
}

it('empty list shows pleaseSelect only', () => {
  const { page, select, submit } = open([])
  expect(select.props()).toMatchObject({ placeholder: 'commonStr.pleaseSelect', options: [] })
  submit()
  expect(fetchCertPaths).not.toHaveBeenCalled()
  expect(page.emitted('close')).toHaveLength(1)
})
it('submit fetches cert paths', async () => {
  const paths = { pem: '/a.pem', key: '/a.key' }
  vi.mocked(fetchCertPaths).mockResolvedValue(paths)
  const { page, select, submit } = open()
  select.vm.$emit('update:value', 'a')
  submit()
  await flushPromises()
  expect(fetchCertPaths).toHaveBeenCalledWith('a')
  expect(page.emitted('selected')).toEqual([[paths]])
  expect(page.emitted('close')).toHaveLength(1)
})
it('searchable select', () => {
  expect(open().select.props()).toMatchObject({ showSearch: true, optionFilterProp: 'label', options: [{ label: 'foo.test', value: 'a' }] })
})
it('ignores late certificate paths after reopening', async () => {
  let resolve!: (paths: { pem: string; key: string }) => void
  vi.mocked(fetchCertPaths).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const { page, select, submit } = open()
  select.vm.$emit('update:value', 'a')
  submit()
  await page.setProps({ open: false })
  await page.setProps({ open: true })
  resolve({ pem: '/old.pem', key: '/old.key' })
  await flushPromises()
  expect(page.emitted('selected')).toBeUndefined()
  expect(page.emitted('close')).toBeUndefined()
})

it.each(['success', 'error'])('ignores a late %s immediately after cancel without reopening', async result => {
  const { page, select, submit } = open()
  select.vm.$emit('update:value', 'a')
  let finish!: () => void
  vi.mocked(fetchCertPaths).mockReturnValueOnce(new Promise((resolve, reject) => {
    finish = () => result === 'success' ? resolve({ pem: '/old.pem', key: '/old.key' }) : reject(new Error('late'))
  }))
  submit()
  page.getComponent(FormModal).vm.$emit('cancel')
  // The parent may not have propagated open=false when the request settles.
  finish()
  await flushPromises()
  await page.setProps({ open: false })
  expect(page.emitted('selected')).toBeUndefined()
  expect(page.emitted('close')).toHaveLength(1)
  expect(notifyError).not.toHaveBeenCalled()
})
