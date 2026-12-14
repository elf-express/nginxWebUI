import { message } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from './http'
import { t } from './i18n'

/** 後端有訊息就顯示後端訊息，否則顯示 fallbackKey 的翻譯 */
export function notifyError(err: unknown, fallbackKey = 'commonStr.errorInfo'): void {
  if (err instanceof SessionExpiredError) {
    return
  }
  console.error(err)
  const serverMsg = err instanceof ApiError ? err.message : ''
  message.error(serverMsg || t(fallbackKey))
}
