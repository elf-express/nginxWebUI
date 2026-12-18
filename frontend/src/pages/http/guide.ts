import type { Params } from '../../shared/http'

export interface GuideForm {
  mimeTypes: boolean
  keepalive_timeout: string
  gzip: boolean
  gzip_min_length: string
  gzip_comp_level: string
  gzipTypes: { js: boolean; css: boolean; json: boolean; xml: boolean }
  client_max_body_size: string
  client_header_buffer_size: string
  client_body_buffer_size: string
  server_names_hash_bucket_size: string
  proxy_headers_hash_max_size: string
  proxy_headers_hash_bucket_size: string
  logStatus: boolean
  webSocket: boolean
}

export const GUIDE_ROWS = [
  { name: 'mimeTypes', tip: 'includeMime', label: 'include mime.types' },
  { name: 'keepalive_timeout', tip: 'timeout', unit: 's' },
  { name: 'gzip', tip: 'gzip' },
  { name: 'gzip_min_length', tip: 'gzipMinLength', unit: 'k' },
  { name: 'gzip_comp_level', tip: 'gzipCompLevel', unit: '' },
  { name: 'gzipTypes', tip: 'gzipType', label: 'gzip_types' },
  { name: 'client_max_body_size', tip: 'maxBodySize', unit: 'm' },
  { name: 'client_header_buffer_size', tip: 'headerBufferSize', unit: 'k' },
  { name: 'client_body_buffer_size', tip: 'bodyBufferSize', unit: 'm' },
  { name: 'server_names_hash_bucket_size', tip: 'serverNamesHash', unit: '' },
  { name: 'proxy_headers_hash_max_size', tip: 'proxyHeadersMax', unit: '' },
  { name: 'proxy_headers_hash_bucket_size', tip: 'proxyHeadersHash', unit: '' },
  { name: 'logStatus', tip: 'logStatusTips' },
  { name: 'webSocket', tip: 'webSocketTips' },
] as const

export function defaultGuideForm(): GuideForm {
  return {
    mimeTypes: true,
    keepalive_timeout: '75',
    gzip: true,
    gzip_min_length: '4',
    gzip_comp_level: '4',
    gzipTypes: { js: true, css: true, json: true, xml: true },
    client_max_body_size: '1024',
    client_header_buffer_size: '32',
    client_body_buffer_size: '8',
    server_names_hash_bucket_size: '512',
    proxy_headers_hash_max_size: '51200',
    proxy_headers_hash_bucket_size: '6400',
    logStatus: false,
    webSocket: false,
  }
}
export const GZIP_MIME = {
  js: 'application/javascript application/x-javascript text/javascript ',
  css: 'text/css ',
  json: 'application/json ',
  xml: 'application/xml ',
}
export function guideJson(form: GuideForm): string {
  const params: { name: string; value: string; unit: string }[] = []
  for (const row of GUIDE_ROWS) {
    if ('unit' in row) params.push({ name: row.name, value: form[row.name], unit: row.unit })
    else if (row.name === 'gzip') params.push({ name: 'gzip', value: form.gzip ? 'on' : 'off', unit: '' })
  }
  // 舊頁最後才附加 gzip_types，每個 MIME 字串末尾保留空格。
  let value = ''
  for (const key of Object.keys(GZIP_MIME) as (keyof typeof GZIP_MIME)[]) {
    if (form.gzipTypes[key]) value += GZIP_MIME[key]
  }
  if (value) params.push({ name: 'gzip_types', value, unit: '' })
  return JSON.stringify(params)
}
export function guidePayload(form: GuideForm): Params {
  return {
    json: guideJson(form),
    mimeTypes: String(form.mimeTypes),
    logStatus: String(form.logStatus),
    webSocket: String(form.webSocket),
  }
}
