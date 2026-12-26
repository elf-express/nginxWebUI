import type { MonitorDisk, MonitorLoad } from './types'

type Translate = (key: string, ...args: (string | number)[]) => string

/** 進度條的值：去掉 %、夾在 0–100；讀不到時為 0 */
export function ratioValue(value: string | number | null | undefined): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? '').replace('%', ''))
  if (!Number.isFinite(n)) return 0
  return Math.min(100, Math.max(0, n))
}

/** CPU 卡的說明，格式同舊頁：( 核心數:N / 執行緒數:M ) */
export function cpuDetail(info: Pick<MonitorLoad, 'cpuCount' | 'threadCount'>, t: Translate): string {
  return `( ${t('monitorStr.coreCount')}:${info.cpuCount} / ${t('monitorStr.threadCount')}:${info.threadCount} )`
}

/** 記憶體卡的說明，格式同舊頁：( 已用:X / 總共:Y ) */
export function memDetail(info: Pick<MonitorLoad, 'usedMemory' | 'totalMemorySize'>, t: Translate): string {
  return `( ${t('monitorStr.used')}:${info.usedMemory} / ${t('monitorStr.total')}:${info.totalMemorySize} )`
}

/** 磁碟一列：路徑 (已用 / 總共)；路徑原樣回傳，由 Vue 文字插值顯示 */
export function diskLabel(disk: MonitorDisk): string {
  return `${disk.path} (${disk.used} / ${disk.total})`
}
