import { post } from './http'

export interface MailSetting {
  mail_host: string
  mail_port: string
  mail_from: string
  mail_user: string
  mail_ssl: string
  mail_interval: string
  mail_passSet: boolean
}

export interface MailForm extends Omit<MailSetting, 'mail_passSet'> {
  mail_pass: string
}

const base = '/adminPage/admin'

export function fetchMailSetting(): Promise<MailSetting> {
  return post<MailSetting>(`${base}/getMailSetting`)
}

export function saveMailSetting(form: MailForm): Promise<void> {
  return post(`${base}/updateMailSetting`, { ...form })
}

/** 回傳錯誤訊息的 i18n 鍵；通過回 null。密碼已設定時可留空（後端保留原值） */
export function validateMail(form: MailForm, passSet: boolean): string | null {
  const required = [form.mail_host, form.mail_port, form.mail_from, form.mail_user, form.mail_interval]
  if (required.some(value => value.trim() === '')) return 'mailStr.noFill'
  if (!passSet && form.mail_pass.trim() === '') return 'mailStr.noFill'
  return null
}

export function sendTestMail(mail: string): Promise<void> {
  return post(`${base}/testMail`, { mail })
}

export function isMailLike(mail: string): boolean {
  return mail.includes('@')
}
