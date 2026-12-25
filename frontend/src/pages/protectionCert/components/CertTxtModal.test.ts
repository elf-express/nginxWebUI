import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../../../shared/i18n'
import CertTxtModal from './CertTxtModal.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setMessages({})
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
})
afterEach(() => { vi.unstubAllGlobals() })

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><button class="x" @click="$emit(\'cancel\')" /><slot /><footer><slot name="footer" /></footer></div>',
}

it('title descr headers and literal value', async () => {
  const w = mount(CertTxtModal, {
    props: { open: true, records: [{ domain: '_acme-challenge.a.com', type: 'CNAME', value: '<i>x</i>.auth' }] },
    global: { stubs: { AModal } },
  })
  expect(w.get('h3').text()).toBe('certStr.hostRecords')
  expect(w.text()).toContain('certStr.dnsDescr')
  expect(w.findAll('thead th').map((th) => th.text())).toEqual(['certStr.records', 'certStr.recordsType', 'certStr.recordsValue'])
  expect(w.findAll('tbody tr.ant-table-row').map((tr) => tr.findAll('td').map((td) => td.text()))).toEqual([
    ['_acme-challenge.a.com', 'CNAME', '<i>x</i>.auth'],
  ])
  expect(w.find('td i').exists()).toBe(false)
  const footer = w.findAll('footer button')
  expect(footer.map((b) => b.text())).toEqual(['commonStr.close'])
  await footer[0].trigger('click')
  await w.get('.x').trigger('click')
  expect(w.emitted('close')).toHaveLength(2)
  await w.setProps({ open: false })
  expect(w.find('.dlg').exists()).toBe(false)
})
