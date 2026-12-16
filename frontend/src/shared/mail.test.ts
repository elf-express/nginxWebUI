import { beforeEach, expect, it, vi } from 'vitest'
import { post } from './http'
import { fetchMailSetting, isMailLike, saveMailSetting, sendTestMail, validateMail, type MailForm } from './mail'

vi.mock('./http', () => ({ post: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

const full: MailForm = {
  mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_pass: 'p',
}

it('validateMail requires five fields', () => {
  expect(validateMail(full, true)).toBeNull()
  for (const key of ['mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_interval'] as const) {
    expect(validateMail({ ...full, [key]: '' }, true), key).toBe('mailStr.noFill')
    expect(validateMail({ ...full, [key]: '   ' }, true), key).toBe('mailStr.noFill')
  }
})

it('password required only when not set', () => {
  expect(validateMail({ ...full, mail_pass: '   ' }, false)).toBe('mailStr.noFill')
  expect(validateMail({ ...full, mail_pass: '' }, false)).toBe('mailStr.noFill')
  expect(validateMail({ ...full, mail_pass: '' }, true)).toBeNull()
  expect(validateMail({ ...full, mail_pass: '   ' }, true)).toBeNull()
  expect(validateMail({ ...full, mail_pass: 'x' }, false)).toBeNull()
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
