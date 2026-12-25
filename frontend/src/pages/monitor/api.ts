import { get, post } from '../../shared/http'
import type { MonitorLoad, MonitorPageData, NetworkSample } from './types'

/** 開頁時讀一次：磁碟、是否已設定 nginx 路徑與目前的路徑 */
export function fetchMonitorPageData(): Promise<MonitorPageData> {
  return get<MonitorPageData>('/adminPage/monitor/pageData')
}

/** CPU 與記憶體；與舊頁相同是無參數的 POST */
export function fetchLoad(): Promise<MonitorLoad> {
  return post<MonitorLoad>('/adminPage/monitor/load')
}

/** 網速；與舊頁相同是無參數的 POST */
export function fetchNetwork(): Promise<NetworkSample> {
  return post<NetworkSample>('/adminPage/monitor/network')
}

/** 初始化引導：參數與舊頁相同，只有 nginxExe、nginxDir（限超管，後端擋） */
export function saveNginxGuide(nginxExe: string, nginxDir: string): Promise<void> {
  return post('/adminPage/monitor/addNginxGiudeOver', { nginxExe, nginxDir })
}

/** 設定成功後照舊整頁重新載入 */
export function reloadPage(target: Pick<Location, 'reload'> = window.location): void {
  target.reload()
}
