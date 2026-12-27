import { fromParamJson, toParamJson } from '../../shared/params'
import { isGeneratableRewriteListen, isValidListen } from './listen'
import type { ServerDetail, ServerOptions } from './types'

export interface ServerForm {
  id: string
  proxyType: 0 | 1 | 2
  ip: string
  port: string
  def: 0 | 1
  proxyProtocol: 0 | 1
  ipv6: 0 | 1
  serverName: string
  passwordId: string
  proxyUpstreamId: string
  ssl: 0 | 1
  pem: string
  key: string
  http2: 0 | 1 | 2
  tls: ('TLSv1.2' | 'TLSv1.3')[]
  rewrite: 0 | 1
  rewriteIp: string
  rewritePort: string
  paramJson: string
}

const TLS_VERSIONS = ['TLSv1.2', 'TLSv1.3'] as const

export function splitListen(value: string | null | undefined): { ip: string; port: string } {
  const listen = value ?? ''
  const colon = listen.lastIndexOf(':')
  if (colon < 0) return { ip: '', port: listen }
  return {
    ip: listen.slice(0, colon).replace('[', '').replace(']', ''),
    port: listen.slice(colon + 1),
  }
}

export function joinListen(ip: string, port: string): string {
  const host = ip.trim()
  if (!host) return port.trim()
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port.trim()
}

export function newServerForm(options: ServerOptions): ServerForm {
  return {
    id: '', proxyType: 0, ip: '', port: '', def: 0, proxyProtocol: 0, ipv6: 0,
    serverName: '', passwordId: '', proxyUpstreamId: options.upstreamTcpList[0]?.id ?? '',
    ssl: 0, pem: '', key: '', http2: 2, tls: [...TLS_VERSIONS],
    rewrite: 1, rewriteIp: '', rewritePort: '80', paramJson: '[]',
  }
}

export function formFromDetail(detail: ServerDetail, mode: 'edit' | 'clone'): ServerForm {
  const { server } = detail
  const rewriteListen = splitListen(server.rewriteListen)
  const protocols = (server.protocols ?? '').trim().split(/\s+/)
  // 有效且不重複的設定保留原順序。舊資料含重複或不支援的版本時才正規化。
  const tls = TLS_VERSIONS.filter(version => protocols.includes(version))
  if (tls.length === protocols.length) tls.sort((a, b) => protocols.indexOf(a) - protocols.indexOf(b))
  return {
    id: mode === 'edit' ? server.id : '',
    proxyType: server.proxyType === 1 || server.proxyType === 2 ? server.proxyType : 0,
    ...splitListen(server.listen),
    def: server.def === 1 ? 1 : 0,
    proxyProtocol: server.proxyProtocol === 1 ? 1 : 0,
    ipv6: server.ipv6 === 1 ? 1 : 0,
    serverName: server.serverName ?? '',
    passwordId: server.passwordId ?? '',
    proxyUpstreamId: server.proxyUpstreamId ?? '',
    ssl: server.ssl === 1 ? 1 : 0,
    pem: server.pem ?? '',
    key: server.key ?? '',
    http2: server.http2 === 0 || server.http2 === 1 ? server.http2 : 2,
    tls,
    rewrite: server.rewrite === 0 ? 0 : 1,
    rewriteIp: rewriteListen.ip,
    rewritePort: rewriteListen.port,
    paramJson: toParamJson(fromParamJson(detail.paramJson), true),
  }
}

export function toServerJson(form: ServerForm): string {
  const rewriteListen = form.rewritePort.trim() ? joinListen(form.rewriteIp, form.rewritePort) : ''
  return JSON.stringify({
    id: form.id,
    proxyType: form.proxyType,
    proxyUpstreamId: form.proxyUpstreamId,
    listen: joinListen(form.ip, form.port),
    proxyProtocol: form.proxyProtocol,
    def: form.def,
    ipv6: form.ipv6,
    serverName: form.serverName,
    ssl: form.ssl,
    pem: form.pem,
    key: form.key,
    rewrite: form.rewrite,
    rewriteListen: form.rewrite === 1 ? rewriteListen : undefined,
    http2: form.http2,
    passwordId: form.passwordId,
    protocols: form.tls.join(' '),
  })
}

export function validateServerForm(form: ServerForm): string | null {
  if (!form.port.trim()) return 'serverStr.noPort'
  if (form.proxyType !== 0 && !form.proxyUpstreamId) return 'serverStr.noTcpUpstream'
  if (!isValidListen(joinListen(form.ip, form.port))) return 'serverStr.listenInvalid'
  const showRewrite = form.proxyType === 0 && form.ssl === 1 && form.rewrite === 1
  if (showRewrite && form.rewritePort.trim()) {
    const rewriteListen = joinListen(form.rewriteIp, form.rewritePort)
    if (!isValidListen(rewriteListen)) return 'serverStr.listenInvalid'
    if (!isGeneratableRewriteListen(rewriteListen, form.ipv6 === 1)) return 'serverStr.rewriteListenInvalid'
  }
  return null
}
