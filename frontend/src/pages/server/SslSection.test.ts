import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Select, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { uploadCertFile } from './api'
import { newServerForm, type ServerForm } from './form'
import { EMPTY_OPTIONS } from './types'
import SslSection from './SslSection.vue'

vi.mock('./api', () => ({ uploadCertFile: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function open(fields: Partial<ServerForm> = {}) {
  const form: ServerForm = { ...newServerForm(EMPTY_OPTIONS), ssl: 1, ...fields }
  return mount(SslSection, { props: { form, certList: [] }, global: { stubs: { ServerFilePicker: true, CertSelectModal: true } } })
}
it('hidden when ssl off', () => {
  expect(open({ ssl: 0 }).text()).toBe('')
})
it('controls when ssl on', () => {
  const page = open()
  for (const action of ['select-cert', 'pick-pem', 'pick-key']) expect(page.find('[data-action="' + action + '"]').exists()).toBe(true)
  expect(page.findAllComponents(FilePickButton).map(b => b.text())).toEqual(['serverStr.uploadPem', 'serverStr.uploadKey'])
  expect(page.getComponent(Select).props('options')!.map(o => o.label)).toEqual([
    'commonStr.yes (serverStr.http2New)', 'commonStr.yes (serverStr.http2Old)', 'commonStr.no',
  ])
  expect(page.findAll('.ant-checkbox-wrapper').map(b => b.text())).toEqual(['TLSv1.2', 'TLSv1.3'])
})
it('rewrite only for http', () => {
  expect(open().find('#server-rewrite').exists()).toBe(true)
  expect(open({ proxyType: 1 }).find('#server-rewrite').exists()).toBe(false)
})
it('rewrite label and options', () => {
  const page = open({ proxyType: 0 })
  expect(page.get('label[for="server-rewrite"]').text()).toBe('serverStr.httpToHttps')
  const select = page.findAllComponents(Select).find(item => item.find('#server-rewrite').exists())!
  expect(select.props('options')).toEqual([{ value: 1, label: 'commonStr.yes' }, { value: 0, label: 'commonStr.no' }])
})
it('udp hides rewrite fields', () => {
  const page = open({ proxyType: 2 })
  expect(page.find('#server-http2').exists()).toBe(true)
  for (const id of ['server-rewrite', 'server-rewriteIp', 'server-rewritePort']) {
    expect(page.find('#' + id).exists(), id).toBe(false)
  }
})
it('rewrite no hides port', () => {
  expect(open({ rewrite: 0 }).find('#server-rewritePort').exists()).toBe(false)
})
it('upload failure shows error', async () => {
  vi.mocked(uploadCertFile).mockRejectedValue(new Error())
  const page = open()
  for (const button of page.findAllComponents(FilePickButton)) {
    button.vm.$emit('picked', new File([], 'test'))
    await flushPromises()
  }
  expect(message.error).toHaveBeenCalledTimes(2)
})
it('picker writes pem and key', async () => {
  const page = open()
  for (const key of ['pem', 'key']) {
    await page.get('[data-action="pick-' + key + '"]').trigger('click')
    page.getComponent(ServerFilePicker).vm.$emit('select', '/' + key)
    await flushPromises()
    expect(page.emitted('update:form')!.at(-1)![0]).toMatchObject({ [key]: '/' + key })
  }
})
it('ignores upload result after closing the form', async () => {
  let resolve!: (path: string) => void
  vi.mocked(uploadCertFile).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const page = open()
  page.getComponent(FilePickButton).vm.$emit('picked', new File([], 'old.pem'))
  page.unmount()
  resolve('/old.pem')
  await flushPromises()
  expect(page.emitted('update:form')).toBeUndefined()
})

const TICKET = '/tmp/8f14e45f-ceea-467f-a9f8-1c9d0b6a3e21/a.pem'
async function uploadPem(page: ReturnType<typeof open>) {
  vi.mocked(uploadCertFile).mockResolvedValueOnce(TICKET)
  page.findAllComponents(FilePickButton)[0].vm.$emit('picked', new File(['x'], 'a.pem'))
  await flushPromises()
  const sent = page.emitted('update:form')!.at(-1)![0] as ServerForm
  await page.setProps({ form: sent })
  return sent
}
it('upload success shows file name only', async () => {
  const page = open()
  const sent = await uploadPem(page)
  expect(sent.pem).toBe(TICKET)
  expect(page.get('.pem-path').text()).toBe('a.pem')
  expect(page.get('.key-path').text()).toBe('')
})
it('picking a path after upload shows the full path', async () => {
  const page = open()
  await uploadPem(page)
  await page.get('[data-action="pick-pem"]').trigger('click')
  page.getComponent(ServerFilePicker).vm.$emit('select', '/etc/ssl/site.pem')
  await flushPromises()
  await page.setProps({ form: page.emitted('update:form')!.at(-1)![0] as ServerForm })
  expect(page.get('.pem-path').text()).toBe('/etc/ssl/site.pem')
})
