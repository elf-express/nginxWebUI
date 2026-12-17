import { resultPlain, toResultText } from '../../shared/nginxResult'
import type { DiagMatch } from './types'

export const DIAG_RULES: ReadonlyArray<{ re: RegExp; desc: string; tip: string }> = [
  { re: /unknown directive "([^"]+)"/i, desc: 'confStr.diagUnknownDir', tip: 'confStr.diagUnknownDirTip' },
  { re: /host not found in upstream "([^"]+)"/i, desc: 'confStr.diagUpstream', tip: 'confStr.diagUpstreamTip' },
  { re: /bind\(\) to [^:]+:(\d+) failed/i, desc: 'confStr.diagBindFail', tip: 'confStr.diagBindFailTip' },
  { re: /open\(\) "[^"]+" failed \(2: No such file/i, desc: 'confStr.diagFileNotFound', tip: 'confStr.diagFileNotFoundTip' },
  { re: /SSL: error:/i, desc: 'confStr.diagSslError', tip: 'confStr.diagSslErrorTip' },
  { re: /ssl_certificate.*No such file/i, desc: 'confStr.diagSslError', tip: 'confStr.diagSslErrorTip' },
  { re: /zero size shared memory zone/i, desc: 'confStr.diagZeroZone', tip: 'confStr.diagZeroZoneTip' },
  { re: /duplicate location "([^"]+)"/i, desc: 'confStr.diagDupLocation', tip: 'confStr.diagDupLocationTip' },
  { re: /conflicting server name "([^"]+)"/i, desc: 'confStr.diagDupServer', tip: 'confStr.diagDupServerTip' },
  { re: /nginx\.pid|open\(\).*\.pid.*failed|PID|cannot find the file/i, desc: 'confStr.diagPidError', tip: 'confStr.diagPidErrorTip' },
  { re: /the "ssl" directive is deprecated/i, desc: 'confStr.diagSslDeprecated', tip: 'confStr.diagSslDeprecatedTip' },
  { re: /\(13: Permission denied\)/i, desc: 'confStr.diagPermission', tip: 'confStr.diagPermissionTip' },
  { re: /\(1: Operation not permitted\)/i, desc: 'confStr.diagPermission', tip: 'confStr.diagPermissionTip' },
  { re: /unexpected end of file|unexpected "}"|invalid number of arguments|invalid parameter/i, desc: 'confStr.diagSyntaxError', tip: 'confStr.diagSyntaxErrorTip' },
]

export function diagnose(plain: string): DiagMatch[] {
  const text = plain.replace(/\n/g, ' ')
  return DIAG_RULES.flatMap(({ re, desc, tip }) => {
    const match = text.match(re)
    return match ? [{ detail: match[1] ?? '', descKey: desc, tipKey: tip }] : []
  })
}

export function diagnoseRaw(raw: string): DiagMatch[] {
  return diagnose(resultPlain(toResultText(raw)))
}
