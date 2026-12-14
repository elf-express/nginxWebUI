import { expect, it } from 'vitest'
import { isMailLike, validateMail, type MailForm } from './mail'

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
