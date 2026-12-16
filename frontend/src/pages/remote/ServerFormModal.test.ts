import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Select } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NO_GROUP_VALUE, toPickerNodes } from '../../shared/tree'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import TreePicker from '../../shared/components/TreePicker.vue'
import RemoteCaptchaModal from '../../shared/components/RemoteCaptchaModal.vue'
import FormModal from '../../shared/components/FormModal.vue'
import ServerFormModal from './ServerFormModal.vue'
import { addOver, getAuth } from './api'
import type { ServerForm } from './types'

vi.mock('./api', () => ({ getAuth: vi.fn(), addOver: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
})
const groupTree = toPickerNodes([{ name: 'remoteStr.noGroup', value: '' }, { name: 'G', value: 'g', children: [] }],
  { groupSelectable: true })
const edit: ServerForm = { id: 's', descr: 'S', ip: '::1', port: '80', name: 'user', pass: '', protocol: 'https', parentId: 'g' }
async function show(initial: ServerForm | null = null, superAdmin = true) {
  const w = mount(ServerFormModal, {
    props: { open: true, initial, groupTree, superAdmin },
    global: { stubs: { RemoteCaptchaModal: true, FormModal: { template: '<div><slot /></div>' } } },
  })
  const form = w.getComponent(FormModal)
  const captcha = w.getComponent(RemoteCaptchaModal)
  const picker = w.getComponent(TreePicker)
  const input = (key: string) => w.get<HTMLInputElement>('#remote-' + key)
  async function submit() {
    form.vm.$emit('submit')
    await flushPromises()
  }
  async function fill() {
    await input('ip').setValue('::1')
    await input('port').setValue('80')
    await input('name').setValue('user')
    await input('pass').setValue('pw')
  }
  async function verify() {
    captcha.vm.$emit('update:code', '12')
    captcha.vm.$emit('submit')
    await flushPromises()
  }
  return { w, form, captcha, picker, input, submit, fill, verify }
}

it('add defaults', async () => {
  const { w, input, picker, form } = await show()
  expect(form.attributes('title')).toBe('remoteStr.add')
  for (const field of ['descr', 'ip', 'port', 'name', 'pass']) expect(input(field).element.value).toBe('')
  expect(w.getComponent(Select).props('value')).toBe('http')
  expect(picker.props('value')).toBe(NO_GROUP_VALUE)
})
it.each([
  ['pass', ' ', 'notFill'], ['ip', 'a b', 'ipInvalid'], ['port', '70000', 'portInvalid'],
])('invalid %s warns without captcha', async (key, value, warning) => {
  const { fill, input, submit, captcha } = await show()
  await fill()
  await input(key).setValue(value)
  await submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.' + warning)
  expect(captcha.props('open')).toBe(false)
  expect(getAuth).not.toHaveBeenCalled()
})
it('restricted user has no noGroup and must choose', async () => {
  const { picker, fill, submit, captcha } = await show(null, false)
  expect(picker.props('treeData')).toEqual(groupTree.slice(1))
  await fill()
  await submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.notFill')
  expect(captcha.props('open')).toBe(false)
  picker.vm.$emit('update:value', 'g')
  await submit()
  expect(captcha.props('open')).toBe(true)
})
it('captcha url uses raw ip and a new nonce for each refresh', async () => {
  const { fill, submit, captcha } = await show()
  await fill()
  const time = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    await submit()
    const url = captcha.props('imageUrl')
    expect(decodeURIComponent(url)).toContain('http://::1:80/')
    captcha.vm.$emit('refresh')
    await flushPromises()
    expect(captcha.props('imageUrl')).not.toBe(url)
  } finally { time.mockRestore() }
})
async function opened() {
  const controls = await show()
  await controls.fill()
  await controls.submit()
  return controls
}
it('auth true switches to auth step then addOver with auth', async () => {
  const { w, captcha, verify } = await opened()
  vi.mocked(getAuth).mockResolvedValue(true)
  await verify()
  expect(captcha.props('step')).toBe('auth')
  expect(addOver).not.toHaveBeenCalled()
  captcha.vm.$emit('update:authCode', '34')
  captcha.vm.$emit('submit')
  await flushPromises()
  expect(addOver).toHaveBeenCalledWith(expect.objectContaining({ pass: 'pw' }), '12', '34')
  expect(w.emitted('saved')).toHaveLength(1)
  expect(captcha.props('open')).toBe(false)
})
it('auth false calls addOver directly', async () => {
  const { verify } = await opened()
  vi.mocked(getAuth).mockResolvedValue(false)
  await verify()
  expect(addOver).toHaveBeenCalledWith(expect.anything(), '12', '')
})
it('getAuth failure shows msg and refreshes image', async () => {
  const { captcha, verify } = await opened()
  const url = captcha.props('imageUrl')
  vi.mocked(getAuth).mockRejectedValue('error')
  await verify()
  expect(notifyError).toHaveBeenCalledWith('error')
  expect(captcha.props('imageUrl')).not.toBe(url)
  expect(addOver).not.toHaveBeenCalled()
})
it('addOver failure returns to code step', async () => {
  const { captcha, verify } = await opened()
  const url = captcha.props('imageUrl')
  vi.mocked(getAuth).mockResolvedValue(true)
  await verify()
  vi.mocked(addOver).mockRejectedValue('failed')
  captcha.vm.$emit('update:authCode', '34')
  captcha.vm.$emit('submit')
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith('failed')
  expect(captcha.props()).toMatchObject({ open: true, step: 'code', code: '', authCode: '' })
  expect(captcha.props('imageUrl')).not.toBe(url)
})
it('double submit sends one getAuth', async () => {
  const { captcha } = await opened()
  captcha.vm.$emit('submit')
  captcha.vm.$emit('submit')
  await flushPromises()
  expect(getAuth).toHaveBeenCalledTimes(1)
})
it('reopen resets captcha step and code', async () => {
  const { captcha, verify, input, submit } = await opened()
  vi.mocked(getAuth).mockResolvedValue(true)
  await verify()
  captcha.vm.$emit('update:authCode', '34')
  captcha.vm.$emit('cancel')
  await input('ip').setValue('localhost')
  expect(captcha.props('open')).toBe(false)
  await submit()
  expect(captcha.props()).toMatchObject({ open: true, step: 'code', code: '', authCode: '' })
  expect(decodeURIComponent(captcha.props('imageUrl'))).toContain('http://localhost:80/')
})
it.each([true, false])('reopen add after edit resets fields for superAdmin=%s', async superAdmin => {
  const { w, input, picker } = await show(edit, superAdmin)
  await input('pass').setValue('pw')
  await w.setProps({ open: false })
  await w.setProps({ open: true, initial: null })
  for (const key of ['ip', 'port', 'name', 'pass', 'descr']) expect(input(key).element.value).toBe('')
  expect(w.getComponent(Select).props('value')).toBe('http')
  expect(picker.props('value')).toBe(superAdmin ? NO_GROUP_VALUE : '')
})
it('edit fills fields and empty password', async () => {
  const { input, picker, form } = await show(edit)
  expect(form.attributes('title')).toBe('remoteStr.edit')
  for (const field of ['ip', 'port', 'name', 'pass', 'descr'] as const) expect(input(field).element.value).toBe(edit[field])
  expect(picker.props('value')).toBe('g')
})
it('edit ungrouped server shows noGroup', async () => {
  const { picker, input, submit, verify } = await show({ ...edit, parentId: null })
  expect(picker.text()).toContain('remoteStr.noGroup')
  await input('pass').setValue('pw')
  await submit()
  await verify()
  expect(addOver).toHaveBeenCalledWith(expect.objectContaining({ parentId: '' }), '12', '')
})

it('http shows warning', async () => {
  const { w } = await show()
  expect(w.get('[data-role="http-warn"]').text()).toBe(t('remoteStr.httpWarn'))
})
it('https hides warning', async () => {
  const { w } = await show()
  const select = w.getComponent(Select)
  select.vm.$emit('update:value', 'https')
  await flushPromises()
  expect(w.find('[data-role="http-warn"]').exists()).toBe(false)
  select.vm.$emit('update:value', 'http')
  await flushPromises()
  expect(w.get('[data-role="http-warn"]').text()).toBe(t('remoteStr.httpWarn'))
})
it('editing https node hides warning', async () => {
  const { w } = await show(edit)
  expect(w.find('[data-role="http-warn"]').exists()).toBe(false)
})
