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

export const SMTP_CARD_URL = '/adminPage/admin#smtp-card'

export function fetchMailSetting(): Promise<MailSetting> {
  return post<MailSetting>(`${base}/getMailSetting`)
}

export function saveMailSetting(form: MailForm): Promise<void> {
  return post(`${base}/updateMailSetting`, { ...form })
}

const REQUIRED = ['mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_pass', 'mail_interval'] as const

/** 還沒填的必填欄。密碼已設定時可留空（後端保留原值） */
export function missingMailFields(form: MailForm, passSet: boolean): (typeof REQUIRED)[number][] {
  return REQUIRED.filter(key => !(key === 'mail_pass' && passSet) && form[key].trim() === '')
}

/** 回傳錯誤訊息的 i18n 鍵；通過回 null */
export function validateMail(form: MailForm, passSet: boolean): string | null {
  return missingMailFields(form, passSet).length ? 'mailStr.noFill' : null
}

export function sendTestMail(mail: string): Promise<void> {
  return post(`${base}/testMail`, { mail })
}

export function isMailLike(mail: string): boolean {
  return mail.includes('@')
}

/** 一個以上的信箱，用逗號或分號隔開；規則同後端 MonitorSettingCheck */
export function isRecipientList(mail: string): boolean {
  return mail.split(/[,;]/).every(address => /^[^@\s]+@[^@\s]+$/.test(address.trim()))
}

/** 收件人與「Nginx 停止時寄信」的開關 */
export async function fetchNginxStatus(): Promise<{ mail: string; monitor: boolean }> {
  const data = await post<{ mail: string | null; nginxMonitor: string }>('/adminPage/remote/nginxStatus')
  return { mail: data.mail ?? '', monitor: data.nginxMonitor === 'true' }
}

export function saveNginxStatus(mail: string, monitor: boolean): Promise<void> {
  return post('/adminPage/remote/nginxOver', { mail, nginxMonitor: monitor ? 'true' : 'false' })
}
