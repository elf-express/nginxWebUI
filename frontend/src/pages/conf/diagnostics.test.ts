import { describe, expect, it } from 'vitest'
import { diagnose, diagnoseRaw } from './diagnostics'

describe('nginx diagnostics', () => {
  it('detail keeps literal markup', () => {
    expect(diagnose('unknown directive "<literal>"')).toEqual([{
      detail: '<literal>',
      descKey: 'confStr.diagUnknownDir',
      tipKey: 'confStr.diagUnknownDirTip',
    }])
  })

  it('no match returns empty', () => {
    expect(diagnoseRaw('nginx: the configuration file /etc/nginx/nginx.conf syntax is ok')).toEqual([])
  })
})

it.each([
  ['unknown directive "gzp"', 'diagUnknownDir', 'gzp'],
  ['host not found in upstream "backend.local"', 'diagUpstream', 'backend.local'],
  ['bind() to 0.0.0.0:80 failed', 'diagBindFail', '80'],
  ['open() "/x" failed (2: No such file', 'diagFileNotFound', ''],
  ['SSL: error:', 'diagSslError', ''],
  ['ssl_certificate: No such file', 'diagSslError', ''],
  ['zero size shared memory zone', 'diagZeroZone', ''],
  ['duplicate location "/a"', 'diagDupLocation', '/a'],
  ['conflicting server name "b"', 'diagDupServer', 'b'],
  ['open() "/run/nginx.pid" failed', 'diagPidError', ''],
  ['the "ssl" directive is deprecated', 'diagSslDeprecated', ''],
  ['(13: Permission denied)', 'diagPermission', ''],
  ['(1: Operation not permitted)', 'diagPermission', ''],
  ['invalid parameter', 'diagSyntaxError', ''],
])('%s', (plain, key, detail) => {
  expect(diagnose(plain)).toEqual([{ descKey: 'confStr.' + key, tipKey: 'confStr.' + key + 'Tip', detail }])
})

it('rules in order across br', () => {
  expect(diagnoseRaw('host not found in upstream "bar"<br>unknown directive "foo"').map(m => m.detail)).toEqual(['foo', 'bar'])
})

it('newline counts as one space', () => {
  expect(diagnose('bind() to 0.0.0.0:80\nfailed')[0]?.detail).toBe('80')
})

it('retains literal markup in multiple cards and raw helper uses resultPlain', async () => {
  const { resultPlain, toResultText } = await import('../../shared/nginxResult')
  const img = '<img src=x onerror=window.__x=1>'
  const span = "<span class='green'>b</span>"
  const raw = 'unknown directive "' + img + '"<br>host not found in upstream "' + span + '"'
  expect(diagnoseRaw(raw)).toEqual(diagnose(resultPlain(toResultText(raw))))
  expect(diagnoseRaw(raw).map(m => m.detail)).toEqual([img, span])
})

it('multiple errors multiple cards', () => {
  const raw = 'nginx: [emerg] unknown directive "gzp" in /etc/nginx/nginx.conf:10<br>'
    + 'nginx: [emerg] host not found in upstream "backend.local"'
  expect(diagnoseRaw(raw).map(match => match.detail)).toEqual(['gzp', 'backend.local'])
})

it('diagnoseRaw decodes escaped output', () => {
  const raw = "<span class='blue'>nginx -t -c /h/temp/nginx.conf</span><br>Verify FAIL<br>nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;<br>"
  expect(diagnoseRaw(raw)).toContainEqual(expect.objectContaining({ detail: 'foo', descKey: 'confStr.diagUnknownDir' }))
})
