import { beforeEach, expect, it, vi } from 'vitest'
import { post } from './http'
import {
  fetchMailSetting, fetchNginxStatus, isMailLike, isRecipientList, missingMailFields, saveMailSetting, saveNginxStatus, sendTestMail,
  SMTP_CARD_URL, type MailForm,
} from './mail'

vi.mock('./http', () => ({ post: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

const full: MailForm = {
  mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_pass: 'p',
}

it('missingMailFields requires five fields', () => {
  expect(missingMailFields(full, true)).toEqual([])
  for (const key of ['mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_interval'] as const) {
    expect(missingMailFields({ ...full, [key]: '' }, true)).toEqual([key])
    expect(missingMailFields({ ...full, [key]: '   ' }, true)).toEqual([key])
  }
})

it('password required only when not set', () => {
  expect(missingMailFields({ ...full, mail_pass: '   ' }, false)).toEqual(['mail_pass'])
  expect(missingMailFields({ ...full, mail_pass: '' }, false)).toEqual(['mail_pass'])
  expect(missingMailFields({ ...full, mail_pass: '' }, true)).toEqual([])
  expect(missingMailFields({ ...full, mail_pass: '   ' }, true)).toEqual([])
  expect(missingMailFields({ ...full, mail_pass: 'x' }, false)).toEqual([])
})

it('isMailLike checks at sign', () => {
  expect(isMailLike('a@b')).toBe(true)
  expect(isMailLike('ab')).toBe(false)
  expect(isMailLike('')).toBe(false)
})

it('fetchMailSetting reads the local setting with POST and no body', async () => {
  await fetchMailSetting()
  expect(post).toHaveBeenLastCalledWith('/adminPage/admin/getMailSetting')
  expect(vi.mocked(post).mock.calls.at(-1)).toHaveLength(1)
})

it('saveMailSetting forwards every form field including mail_pass', async () => {
  await saveMailSetting(full)
  expect(post).toHaveBeenLastCalledWith('/adminPage/admin/updateMailSetting', { ...full })
  expect(Object.keys(vi.mocked(post).mock.calls.at(-1)?.[1] as object)).toContain('mail_pass')
})

it('sendTestMail posts the mail address', async () => {
  await sendTestMail('a@b.c')
  expect(post).toHaveBeenLastCalledWith('/adminPage/admin/testMail', { mail: 'a@b.c' })
})

it.each(['a@b.c', 'a@b.c, d@e.f', 'a@b.c;d@e.f'])('isRecipientList accepts %s', list => {
  expect(isRecipientList(list)).toBe(true)
})

it.each(['', 'abc', 'a@b.c,,d@e.f', 'a@b.c,', 'a@b@c', 'a @b.c', 'a@'])('isRecipientList rejects "%s"', list => {
  expect(isRecipientList(list)).toBe(false)
})

it.each([
  [{ mail: 'a@b.c', nginxMonitor: 'true' }, { mail: 'a@b.c', monitor: true }],
  [{ mail: null, nginxMonitor: 'false' }, { mail: '', monitor: false }],
  [{ mail: null, nginxMonitor: '' }, { mail: '', monitor: false }],
  [{ mail: null, nginxMonitor: null }, { mail: '', monitor: false }],
  [{ mail: null, nginxMonitor: 'TRUE' }, { mail: '', monitor: false }],
])('fetchNginxStatus reads %o', async (data, expected) => {
  vi.mocked(post).mockResolvedValueOnce(data)
  expect(await fetchNginxStatus()).toEqual(expected)
  expect(post).toHaveBeenLastCalledWith('/adminPage/remote/nginxStatus')
})

it('saveNginxStatus sends the recipients and the switch', async () => {
  await saveNginxStatus('a@b.c', true)
  expect(post).toHaveBeenLastCalledWith('/adminPage/remote/nginxOver', { mail: 'a@b.c', nginxMonitor: 'true' })
  await saveNginxStatus('', false)
  expect(post).toHaveBeenLastCalledWith('/adminPage/remote/nginxOver', { mail: '', nginxMonitor: 'false' })
})

it('links to the SMTP card on the administrator page', () => {
  expect(SMTP_CARD_URL).toBe('/adminPage/admin#smtp-card')
})
