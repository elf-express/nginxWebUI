import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DatePicker, Select, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FilePickButton from '../../../shared/components/FilePickButton.vue'
import ServerFilePicker from '../../../shared/components/ServerFilePicker.vue'
import { ApiError, SessionExpiredError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { fetchCertDetail, saveCert, uploadCertFile } from '../api'
import { DNS_PROVIDERS, HW_PLACEHOLDER, PASSWORD_FIELDS, SECRET_FIELDS } from '../certForm'
import { pickerLocaleOf } from '../pickerLocale'
import type { CertRow } from '../types'
import CertFormModal from './CertFormModal.vue'

vi.mock('../api', () => ({ fetchCertDetail: vi.fn(), saveCert: vi.fn(), uploadCertFile: vi.fn() }))
enableAutoUnmount(afterEach)

const detail = (extra: Partial<CertRow> = {}): CertRow => ({
  id: 'c1', domain: 'a.com', type: 0, encryption: 'RSA', dnsType: 'ali', pem: null, key: null,
  ...Object.fromEntries(SECRET_FIELDS.map((f) => [`${f}Set`, false])), ...extra,
} as CertRow)
const manual = (extra: Partial<CertRow> = {}) =>
  detail({ type: 1, pem: '/cert/a/old.pem', key: '/cert/a/old.key', makeTime: 1766034123123, endTime: 1773810123000, ...extra })

beforeEach(() => {
  setMessages({})
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(fetchCertDetail).mockReset().mockResolvedValue(detail())
  vi.mocked(saveCert).mockReset().mockResolvedValue(detail())
  vi.mocked(uploadCertFile).mockReset().mockResolvedValue('/tmp/u/a.pem')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><button class="x" @click="$emit(\'cancel\')" /><slot /><footer><slot name="footer" /></footer></div>',
}
type Props = InstanceType<typeof CertFormModal>['$props']
async function open(props: Partial<Props> = {}) {
  const w = mount(CertFormModal, {
    props: { open: true, mode: 'add', readonly: false, ...props }, global: { stubs: { AModal, ServerFilePicker: true } },
  })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof open>>
const edit = (row: CertRow, props: Partial<Props> = {}) => {
  vi.mocked(fetchCertDetail).mockResolvedValue(row)
  return open({ mode: 'edit', certId: row.id, ...props })
}
const input = (w: W, name: string) => w.get<HTMLInputElement>(`#cert-${name}`)
const select = (w: W, name: string) => w.findAllComponents(Select).find((s) => s.props('id') === `cert-${name}`)!
async function choose(w: W, name: string, value: string) {
  select(w, name).vm.$emit('update:value', value)
  await flushPromises()
}
async function submit(w: W) {
  await w.get('[data-action=cert-submit]').trigger('click')
  await flushPromises()
}
async function pick(w: W, index: number, name: string) {
  w.findAllComponents(FilePickButton)[index].vm.$emit('picked', new File(['x'], name))
  await flushPromises()
}
async function choosePath(w: W, kind: 'pem' | 'key', path: string) {
  await w.get(`[data-action=cert-pick-${kind}]`).trigger('click')
  expect(w.getComponent(ServerFilePicker).props('open')).toBe(true)
  w.getComponent(ServerFilePicker).vm.$emit('select', path)
  w.getComponent(ServerFilePicker).vm.$emit('close')
  await flushPromises()
  expect(w.getComponent(ServerFilePicker).props('open')).toBe(false)
}
const labels = (w: W) => w.findAll('.cert-label').map((l) => l.text())
const sent = () => vi.mocked(saveCert).mock.calls.at(-1)![0]
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('add title placeholder and defaults', async () => {
  const w = await open()
  expect(w.get('h3').text()).toBe('certStr.add')
  expect(input(w, 'domain').attributes('placeholder')).toBe('certStr.support')
  expect(select(w, 'type').props()).toMatchObject({
    value: '2',
    options: [
      { value: '2', label: 'certStr.byDns (certStr.recommend)' },
      { value: '0', label: 'certStr.byApply' },
      { value: '1', label: 'certStr.manualUp' },
    ],
  })
  expect(select(w, 'encryption').props()).toMatchObject({ value: 'RSA', options: [{ value: 'RSA' }, { value: 'ECC' }] })
  expect(labels(w)).toEqual(['certStr.domain', 'certStr.getWay', 'certStr.encryption'])
  expect(w.findAll('label').map((l) => l.attributes('for'))).toEqual(['cert-domain', 'cert-type', 'cert-encryption'])
  expect(w.findAll('footer button').map((b) => b.text())).toEqual(['commonStr.submit', 'commonStr.close'])
  expect(fetchCertDetail).not.toHaveBeenCalled()
  await input(w, 'domain').setValue('b.com')
  await submit(w)
  expect(sent()).toMatchObject({ id: '', cloneFrom: '', domain: 'b.com', type: '2', encryption: 'RSA', dnsType: 'ali' })
  expect(w.emitted('saved')).toHaveLength(1)
  expect(w.emitted('close')).toHaveLength(1)
})

it('switching type shows sections', async () => {
  const w = await open()
  await choose(w, 'type', '0')
  expect(labels(w)).toEqual(['certStr.domain', 'certStr.getWay', 'certStr.encryption', 'certStr.dnsProvider', 'Ali_Key', 'Ali_Secret'])
  await choose(w, 'type', '1')
  expect(labels(w)).toEqual([
    'certStr.domain', 'certStr.getWay', 'pem commonStr.file', 'key commonStr.file', 'certStr.signTime', 'certStr.endTime',
  ])
  expect(w.findAllComponents(FilePickButton).map((b) => b.text())).toEqual(['commonStr.upload pem', 'commonStr.upload key'])
  expect(w.get('[data-action=cert-pick-pem]').text()).toBe('commonStr.selectPath')
  await choose(w, 'type', '2')
  expect(labels(w)).toEqual(['certStr.domain', 'certStr.getWay', 'certStr.encryption'])
})

it('nine providers show their fields', async () => {
  const w = await open()
  await choose(w, 'type', '0')
  expect(select(w, 'dnsType').props('options')).toEqual([
    { value: 'ali', label: 'certStr.aliDns' }, { value: 'dp', label: 'certStr.dnsPod' }, { value: 'tencent', label: 'certStr.tencent' },
    { value: 'cf', label: 'Cloudflare Global' }, { value: 'cfToken', label: 'Cloudflare Token' }, { value: 'gd', label: 'Godaddy' },
    { value: 'hw', label: 'certStr.huawei' }, { value: 'aws', label: 'certStr.aws' }, { value: 'ipv64', label: 'IPv64' },
  ])
  for (const provider of DNS_PROVIDERS) {
    await choose(w, 'dnsType', provider.value)
    expect(labels(w).slice(4)).toEqual(provider.fields.map((f) => f.label))
    expect(w.findAll('label').slice(4).map((l) => l.attributes('for'))).toEqual(provider.fields.map((f) => `cert-${f.name}`))
    for (const f of provider.fields) await input(w, f.name).setValue(`v-${f.name}`)
  }
  await input(w, 'domain').setValue('a.com')
  await submit(w)
  for (const f of DNS_PROVIDERS.flatMap((p) => p.fields)) expect(sent()[f.name]).toBe(`v-${f.name}`)
})

it('secret inputs are password new-password and empty', async () => {
  const w = await edit(detail(Object.fromEntries(SECRET_FIELDS.map((f) => [`${f}Set`, true])) as Partial<CertRow>))
  for (const provider of DNS_PROVIDERS) {
    await choose(w, 'dnsType', provider.value)
    for (const { name } of provider.fields) {
      const password = (PASSWORD_FIELDS as readonly string[]).includes(name)
      expect([name, input(w, name).attributes('type'), input(w, name).attributes('autocomplete'), input(w, name).element.value])
        .toEqual([name, password ? 'password' : 'text', password ? 'new-password' : undefined, ''])
    }
  }
})

it('edit placeholders follow set flags', async () => {
  const w = await edit(detail({ aliKeySet: true, aliSecretSet: true, cfAccountId: 'acc' }))
  expect(fetchCertDetail).toHaveBeenCalledExactlyOnceWith('c1')
  expect(w.get('h3').text()).toBe('certStr.edit')
  expect(input(w, 'domain').element.disabled).toBe(true)
  expect(select(w, 'type').props('disabled')).toBe(false)
  for (const name of ['aliKey', 'aliSecret']) {
    expect(input(w, name).attributes('placeholder')).toBe('certStr.secretSet')
    expect(input(w, name).element.value).toBe('')
  }
  await choose(w, 'dnsType', 'cfToken')
  expect(input(w, 'cfToken').attributes('placeholder') ?? '').toBe('')
  expect(input(w, 'cfAccountId').element.value).toBe('acc')
  expect(input(w, 'cfAccountId').attributes('placeholder') ?? '').toBe('')
})

it('issued cert locks type and encryption', async () => {
  const w = await edit(detail({ type: 2, pem: '/p', key: '/k' }))
  expect(select(w, 'type').props('disabled')).toBe(true)
  expect(select(w, 'encryption').props('disabled')).toBe(true)
})

it('add after edit restores placeholders', async () => {
  const w = await edit(detail({ dnsType: 'hw', hwUsernameSet: true, hwDomainNameSet: true, aliKeySet: true }))
  expect(input(w, 'hwUsername').attributes('placeholder')).toBe('certStr.secretSet')
  await input(w, 'hwUsername').setValue('typed')
  await w.setProps({ open: false })
  await w.setProps({ open: true, mode: 'add', certId: undefined })
  expect(w.get('h3').text()).toBe('certStr.add')
  await choose(w, 'type', '0')
  expect(input(w, 'aliKey').attributes('placeholder') ?? '').toBe('')
  await choose(w, 'dnsType', 'hw')
  for (const name of ['hwUsername', 'hwDomainName']) {
    expect(input(w, name).attributes('placeholder')).toBe(HW_PLACEHOLDER)
    expect(input(w, name).element.value).toBe('')
  }
  expect(input(w, 'hwPassword').attributes('placeholder') ?? '').toBe('')
})

it('required uses flags', async () => {
  const w = await edit(detail({ aliKeySet: true, aliSecretSet: true }))
  await choose(w, 'dnsType', 'gd')
  await submit(w)
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.IncompleteEntry')
  expect(saveCert).not.toHaveBeenCalled()
  await choose(w, 'dnsType', 'ali')
  await submit(w)
  expect(message.warning).toHaveBeenCalledTimes(1)
  expect(sent()).toMatchObject({ id: 'c1', dnsType: 'ali', aliKey: '', aliSecret: '' })
  expect(sent()).not.toHaveProperty('domain')
})

it('domain empty shows error1', async () => {
  const w = await open()
  await submit(w)
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('certStr.error1')
  expect(saveCert).not.toHaveBeenCalled()
})

it('tencent required', async () => {
  const w = await open()
  await input(w, 'domain').setValue('a.com')
  await choose(w, 'type', '0')
  await choose(w, 'dnsType', 'tencent')
  await submit(w)
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.IncompleteEntry')
  expect(saveCert).not.toHaveBeenCalled()
})

it('manual requires both files', async () => {
  const w = await open()
  await input(w, 'domain').setValue('a.com')
  await choose(w, 'type', '1')
  await submit(w)
  await choosePath(w, 'pem', '/tmp/x')
  await submit(w)
  await choosePath(w, 'key', '/tmp/x')
  await submit(w)
  expect(vi.mocked(message.warning).mock.calls).toEqual([['commonStr.IncompleteEntry'], ['commonStr.IncompleteEntry'], ['certStr.error5']])
  expect(saveCert).not.toHaveBeenCalled()
})

it('upload shows file name and failure shows errorInfo', async () => {
  const w = await open()
  await choose(w, 'type', '1')
  await pick(w, 0, 'a.pem')
  expect(w.get('.pem-path').text()).toBe('a.pem')
  expect(w.get('.key-path').text()).toBe('')
  vi.mocked(uploadCertFile).mockRejectedValueOnce(new ApiError(''))
  await pick(w, 0, 'b.pem')
  expect(message.error).toHaveBeenCalledExactlyOnceWith('commonStr.errorInfo')
  expect(w.get('.pem-path').text()).toBe('a.pem')
  vi.mocked(uploadCertFile).mockResolvedValueOnce('/tmp/v/a.key')
  await pick(w, 1, 'a.key')
  expect(w.get('.key-path').text()).toBe('a.key')
  // 取消選檔不上傳
  w.findAllComponents(FilePickButton)[0].vm.$emit('picked', null)
  await flushPromises()
  expect(uploadCertFile).toHaveBeenCalledTimes(3)
  await input(w, 'domain').setValue('a.com')
  await submit(w)
  expect(sent()).toMatchObject({ type: '1', pem: '/tmp/u/a.pem', key: '/tmp/v/a.key' })
})

it('upload in progress blocks submit and a second upload', async () => {
  const w = await edit(manual({ pem: '/cert/a/old.pem', key: null }))
  const first = deferred<string>()
  vi.mocked(uploadCertFile).mockReturnValueOnce(first.promise)
  await pick(w, 0, 'a.pem')
  expect(w.findAllComponents(FilePickButton)[0].getComponent({ name: 'AButton' }).props('loading')).toBe(true)
  expect(w.get('[data-action=cert-pick-key]').attributes('disabled')).toBeDefined()
  expect(w.get('[data-action=cert-submit]').attributes('disabled')).toBeDefined()
  // 上傳中改成別的取得方式會讓舊時間留著，所以一併停用
  expect(select(w, 'type').props('disabled')).toBe(true)
  await pick(w, 1, 'a.key')
  expect(uploadCertFile).toHaveBeenCalledTimes(1)
  first.resolve('/tmp/u/a.pem')
  await flushPromises()
  expect(w.get('[data-action=cert-submit]').attributes('disabled')).toBeUndefined()
  expect(select(w, 'type').props('disabled')).toBe(false)
})

it.each(['resolve', 'reject'] as const)('late upload %s is ignored after reopening', async (end) => {
  const w = await open()
  await choose(w, 'type', '1')
  const late = deferred<string>()
  vi.mocked(uploadCertFile).mockReturnValueOnce(late.promise)
  await pick(w, 0, 'old.pem')
  await w.get('[data-action=cert-close]').trigger('click')
  expect(w.emitted('close')).toHaveLength(1)
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await choose(w, 'type', '1')
  const current = deferred<string>()
  vi.mocked(uploadCertFile).mockReturnValueOnce(current.promise)
  await pick(w, 0, 'new.pem')
  if (end === 'resolve') late.resolve('/tmp/u/old.pem')
  else late.reject(new ApiError('late'))
  await flushPromises()
  expect(w.get('.pem-path').text()).toBe('')
  expect(message.error).not.toHaveBeenCalled()
  // 舊的結束不能把新的上傳標成完成
  expect(w.get('[data-action=cert-submit]').attributes('disabled')).toBeDefined()
  current.resolve('/tmp/u/new.pem')
  await flushPromises()
  expect(w.get('.pem-path').text()).toBe('new.pem')
})

it('pick shows full path', async () => {
  const w = await open()
  await input(w, 'domain').setValue('a.com')
  await choose(w, 'type', '1')
  await pick(w, 0, 'a.pem')
  await choosePath(w, 'key', '/tmp/x.key')
  expect(w.get('.key-path').text()).toBe('/tmp/x.key')
  await submit(w)
  expect(sent()).toMatchObject({ pem: '/tmp/u/a.pem', key: '/tmp/x.key', makeTime: '', endTime: '' })
})

it('edit times show and send millis', async () => {
  const w = await edit(manual())
  const [make, end] = w.findAllComponents(DatePicker)
  for (const picker of [make, end]) {
    expect(picker.props()).toMatchObject({ showTime: true, format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' })
  }
  const shown = input(w, 'makeTime').element.value
  expect(shown).toMatch(/^2025-12-1[78] \d\d:\d\d:03$/)
  expect([w.get('.pem-path').text(), w.get('.key-path').text()]).toEqual(['old.pem', 'old.key'])
  vi.mocked(saveCert).mockRejectedValueOnce(new ApiError('dup'))
  await submit(w)
  const first = sent()
  expect(first).toMatchObject({ makeTime: '1766034123000', endTime: '1773810123000' })
  // 送出失敗不關窗，欄位不變，再送的值相同（D-CE9）
  expect(w.emitted('close')).toBeUndefined()
  expect(input(w, 'makeTime').element.value).toBe(shown)
  await submit(w)
  expect(sent()).toEqual(first)
  // 日期選擇器改值與清空
  make.vm.$emit('update:value', '2025-01-02 03:04:05')
  end.vm.$emit('update:value', null)
  await flushPromises()
  expect([input(w, 'makeTime').element.value, input(w, 'endTime').element.value]).toEqual(['2025-01-02 03:04:05', ''])
  await submit(w)
  expect(sent()).toMatchObject({ makeTime: String(new Date('2025-01-02 03:04:05').getTime()), endTime: '' })
  make.vm.$emit('update:value', null)
  end.vm.$emit('update:value', '2025-01-02 03:04:05')
  await submit(w)
  expect(sent()).toMatchObject({ makeTime: '', endTime: String(new Date('2025-01-02 03:04:05').getTime()) })
})

it('date pickers get the picker locale', async () => {
  const w = await open()
  await choose(w, 'type', '1')
  const pickers = w.findAllComponents(DatePicker)
  expect(pickers).toHaveLength(2)
  for (const picker of pickers) expect(picker.props('locale')).toEqual(pickerLocaleOf(''))
})

it('edit pem change clears times', async () => {
  const w = await edit(manual())
  await choosePath(w, 'key', '/n.key')
  expect(input(w, 'makeTime').element.value).not.toBe('')
  await choosePath(w, 'pem', '/n.pem')
  expect([input(w, 'makeTime').element.value, input(w, 'endTime').element.value]).toEqual(['', ''])
  await submit(w)
  expect(sent()).toMatchObject({ pem: '/n.pem', key: '/n.key', makeTime: '', endTime: '' })
})

it.each([['null', null], ['http error', new ApiError('', 500)]])('detail %s shows errorInfo', async (_, result) => {
  if (result) vi.mocked(fetchCertDetail).mockRejectedValue(result)
  else vi.mocked(fetchCertDetail).mockResolvedValue(null)
  const w = await open({ mode: 'edit', certId: 'gone' })
  expect(message.error).toHaveBeenCalledExactlyOnceWith('commonStr.errorInfo')
  expect(w.find('.dlg').exists()).toBe(false)
  expect(w.emitted('close')).toHaveLength(1)
})

it('session expired closes without message', async () => {
  vi.mocked(fetchCertDetail).mockRejectedValue(new SessionExpiredError())
  const w = await open({ mode: 'edit', certId: 'c1' })
  expect(message.error).not.toHaveBeenCalled()
  expect(w.emitted('close')).toHaveLength(1)
})

it.each(['detail', 'null', 'failure'])('late %s is ignored after closing or switching cert', async (late) => {
  for (const next of [{ open: false }, { certId: 'c2' }, { mode: 'add' as const, certId: undefined }]) {
    const old = deferred<CertRow | null>()
    vi.mocked(fetchCertDetail).mockReset().mockReturnValueOnce(old.promise).mockResolvedValue(detail({ id: 'c2', domain: 'b.com' }))
    const w = await open({ mode: 'edit', certId: 'c1' })
    expect(w.find('.dlg').exists()).toBe(false)
    await w.setProps(next)
    await flushPromises()
    if (late === 'failure') old.reject(new ApiError('late'))
    else old.resolve(late === 'detail' ? detail() : null)
    await flushPromises()
    expect(w.emitted('close')).toBeUndefined()
    expect(w.find('.dlg').exists()).toBe(!('open' in next))
    if (!('open' in next)) expect(input(w, 'domain').element.value).toBe(next.certId ? 'b.com' : '')
  }
  expect(message.error).not.toHaveBeenCalled()
})

it('responses after unmount are ignored', async () => {
  const read = deferred<CertRow | null>()
  vi.mocked(fetchCertDetail).mockReturnValueOnce(read.promise)
  const reading = await open({ mode: 'edit', certId: 'c1' })
  reading.unmount()
  read.reject(new ApiError('late'))

  const upload = deferred<string>()
  vi.mocked(uploadCertFile).mockReturnValueOnce(upload.promise)
  const uploading = await open()
  await choose(uploading, 'type', '1')
  await pick(uploading, 0, 'a.pem')
  uploading.unmount()
  upload.reject(new ApiError('late'))

  const save = deferred<CertRow>()
  vi.mocked(saveCert).mockReturnValueOnce(save.promise)
  const saving = await open()
  await input(saving, 'domain').setValue('a.com')
  await submit(saving)
  saving.unmount()
  save.reject(new ApiError('late'))
  await flushPromises()
  expect(message.error).not.toHaveBeenCalled()
})

it('submit disabled while submitting and backend msg literal', async () => {
  const save = deferred<CertRow>()
  vi.mocked(saveCert).mockReturnValueOnce(save.promise)
  const w = await open()
  await input(w, 'domain').setValue('a.com')
  await submit(w)
  const button = w.get('[data-action=cert-submit]')
  expect(button.attributes('disabled')).toBeDefined()
  expect(button.classes()).toContain('ant-btn-loading')
  await submit(w)
  // 送出中不能關窗，否則結果回來時會關掉之後開的另一個對話框
  await w.get('.x').trigger('click')
  expect(w.emitted('close')).toBeUndefined()
  expect(saveCert).toHaveBeenCalledTimes(1)
  save.reject(new ApiError('<b>x</b>'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('<b>x</b>')
  expect(w.find('.dlg').exists()).toBe(true)
  expect(w.emitted('saved')).toBeUndefined()
  expect(button.attributes('disabled')).toBeUndefined()
  await w.get('.x').trigger('click')
  expect(w.emitted('close')).toHaveLength(1)
})

it('clone sends only cloneFrom', async () => {
  vi.mocked(fetchCertDetail).mockResolvedValue(detail({ aliKeySet: true, aliSecretSet: true }))
  const w = await open({ mode: 'clone', certId: 'c1' })
  expect(w.get('h3').text()).toBe('certStr.edit')
  expect(input(w, 'domain').element.disabled).toBe(false)
  expect([input(w, 'aliKey').element.value, input(w, 'aliSecret').element.value]).toEqual(['', ''])
  await input(w, 'domain').setValue('clone.example.com')
  await submit(w)
  expect(sent()).toMatchObject({ id: '', cloneFrom: 'c1', domain: 'clone.example.com', aliKey: '', aliSecret: '' })
})

it('readonly disables all and only close', async () => {
  for (const row of [manual(), detail()]) {
    const w = await edit(row, { readonly: true })
    expect(w.findAll('footer button').map((b) => b.text())).toEqual(['commonStr.close'])
    expect(w.findAll('input').length).toBeGreaterThan(2)
    expect(w.findAll('input').filter((i) => !(i.element as HTMLInputElement).disabled)).toEqual([])
    expect(w.findAllComponents(FilePickButton)).toHaveLength(0)
    expect(w.find('[data-action^=cert-pick]').exists()).toBe(false)
  }
})

it('literal file name', async () => {
  const name = '<img src=x onerror=alert(1)>.pem'
  const w = await open()
  await choose(w, 'type', '1')
  await pick(w, 0, name)
  await choosePath(w, 'key', '/tmp/<i>k</i>.key')
  expect([w.get('.pem-path').text(), w.get('.key-path').text()]).toEqual([name, '/tmp/<i>k</i>.key'])
  expect(w.find('img').exists() || w.find('.key-path i').exists()).toBe(false)
})
