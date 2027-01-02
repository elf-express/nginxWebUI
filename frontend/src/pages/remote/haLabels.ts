/** 同步項目的類別代號 → 名稱的字串鍵 */
export const ASYC_DATA_LABEL = {
  basic: 'remoteStr.dataBasic',
  http: 'remoteStr.dataHttp',
  stream: 'remoteStr.dataStream',
  server: 'remoteStr.dataServer',
  upstream: 'remoteStr.dataUpstream',
  password: 'remoteStr.dataPassword',
  param: 'remoteStr.dataParam',
  cert: 'remoteStr.dataCert',
  denyAllow: 'remoteStr.dataDenyAllow',
}
export type AsycData = keyof typeof ASYC_DATA_LABEL
