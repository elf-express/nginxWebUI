import { get, post } from '../shared/http'

export function loadNginxInfo(): Promise<{ version: string; modules: string[] }> {
  return get('/adminPage/monitor/nginxInfo')
}

export function loadLocalType(): Promise<string> {
  return post('/adminPage/login/getLocalType')
}
