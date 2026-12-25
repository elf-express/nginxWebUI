import { get } from './http'

/** 本機角色能不能寫入：只有後端明確回布林 true 才算，其餘回應與任何錯誤都當唯讀 */
export async function fetchCanWrite(): Promise<boolean> {
  try {
    const role = await get<{ superAdmin?: unknown } | null | undefined>('/adminPage/protectionCert/role')
    return role?.superAdmin === true
  } catch {
    return false
  }
}
