/** GET monitor/pageData 的一筆磁碟；used、total 是 MonitorService 的字串，percent 為 0–100 的數字（E-739） */
export interface MonitorDisk {
  path: string
  used: string
  total: string
  percent: number
}

/** 硬碟整體用量（E-833）：used、total 是格式化後的字串，percent 為 0–100 的數字 */
export interface DiskSummary {
  used: string
  total: string
  percent: number
}

/** GET monitor/pageData：遠端模式是節點的資料 */
export interface MonitorPageData {
  disks: MonitorDisk[]
  diskSummary?: DiskSummary | null
  isInit: boolean
  nginxExe: string
  nginxDir: string
}

/** POST monitor/load；比例是兩位小數加 % 的字串（例：12.34%） */
export interface MonitorLoad {
  cpuRatio: string
  memRatio: string
  cpuCount: number
  threadCount: number
  usedMemory: string
  totalMemorySize: string
}

/** POST monitor/network：kB/s；time 是伺服器時間，圖表改用瀏覽器收到回應的時間 */
export interface NetworkSample {
  send: number
  receive: number
  time: string
}
