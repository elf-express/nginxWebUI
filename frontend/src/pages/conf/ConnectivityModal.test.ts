import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import ConnectivityModal from './ConnectivityModal.vue'
afterEach(() => vi.unstubAllGlobals())
it('renders columns, literal data and summary', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const row = { server: '<b>x</b>', location: '/test', destination: 'host', status: 'OK' }
  const w = mount(ConnectivityModal, { props: { open: true, results: [row, { ...row, status: 'FAIL' }] },
    global: { stubs: { AModal: { template: '<div><slot/></div>' } } } })
  expect(w.findAll('th').map(th => th.text())).toEqual(['confStr.testConnServer','confStr.testConnLocation','confStr.testConnDest','confStr.testConnStatus'])
  expect(w.get('.conn-fail').text()).toContain('FAIL')
  expect(w.text()).toContain('1 OK / 1 FAIL')
  expect(w.text()).toContain('<b>x</b>')
  expect(w.find('b').exists()).toBe(false)
})
