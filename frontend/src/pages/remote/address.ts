import { fromPickerValue } from '../../shared/tree'
import type { ServerForm } from './types'

// Match Java String.trim(), which leaves ideographic spaces intact.
function trimAscii(raw: string) {
  return raw.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
}

function isIpv6(host: string) {
  const literal = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (!/^[\da-f:]+$/i.test(literal)) return false
  try {
    // URL validates the literal and canonicalizes IPv4-mapped addresses to ::ffff:xxxx:xxxx.
    const canonical = new URL('http://[' + literal + ']/').hostname
    return !/^\[::ffff:[\da-f]+:[\da-f]+\]$/.test(canonical)
  } catch {
    return false
  }
}

export function isValidHost(raw: string) {
  const host = trimAscii(raw)
  if (host.includes(':')) return isIpv6(host)
  if (!host || host.length > 253) return false
  const labels = host.split('.')
  if (/^[\d.]+$/.test(host)) {
    return labels.length === 4 && labels.every(s => /^(0|[1-9]\d{0,2})$/.test(s) && Number(s) <= 255)
  }
  return labels.every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))
}

export function isValidPort(raw: string) {
  const port = trimAscii(raw)
  return /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535
}

export function checkServerForm(form: ServerForm, needGroup: boolean): string | null {
  if (!trimAscii(form.ip) || !trimAscii(form.port) || !form.name.trim() || !form.pass.trim()
    || (needGroup && !fromPickerValue(form.parentId))) return 'remoteStr.notFill'
  if (!isValidHost(form.ip)) return 'remoteStr.ipInvalid'
  if (!isValidPort(form.port)) return 'remoteStr.portInvalid'
  return null
}
