import { get, post } from '../../shared/http'

export interface SsoSetting {
  codeUrl: string
  tokenUrl: string
  userinfoUrl: string
  jsonpath: string
  clientID: string
  needsResave?: boolean
  clientSecretSet: boolean
  callbackUrl?: string
}

export function fetchSso(): Promise<SsoSetting> {
  return get('/adminPage/sso/pageData')
}

export function saveSso(form: SsoSetting & { clientSecret: string; callbackUrl: string }): Promise<void> {
  const { codeUrl, tokenUrl, userinfoUrl, jsonpath, clientID, clientSecret, callbackUrl } = form
  return post('/adminPage/sso/save', { codeUrl, tokenUrl, userinfoUrl, jsonpath, clientID, clientSecret, callbackUrl })
}

export function callbackUrlOf(origin: string): string {
  return `${origin}/adminPage/sso/code`
}
