import type { StatCard } from '../dashboard/model'
import type { DiskSummary, MonitorLoad } from './types'

const DASH = '—'

type Translate = (key: string, ...args: (string | number)[]) => string

/** CPU 卡的說明，格式同舊頁：( 核心數:N / 執行緒數:M ) */
export function cpuDetail(info: Pick<MonitorLoad, 'cpuCount' | 'threadCount'>, t: Translate): string {
  return `( ${t('monitorStr.coreCount')}:${info.cpuCount} / ${t('monitorStr.threadCount')}:${info.threadCount} )`
}

/** 記憶體卡的說明，格式同舊頁：( 已用:X / 總共:Y ) */
export function memDetail(info: Pick<MonitorLoad, 'usedMemory' | 'totalMemorySize'>, t: Translate): string {
  return `( ${t('monitorStr.used')}:${info.usedMemory} / ${t('monitorStr.total')}:${info.totalMemorySize} )`
}

/** 監控首頁的 CPU、記憶體、磁碟三張統計卡（E-833）；nodeLabel 非空字串代表遠端節點，failed 是 load 失敗已停止 */
export function systemCards(
  load: MonitorLoad | null,
  disk: DiskSummary | null | undefined,
  nodeLabel: string,
  t: Translate,
  failed = false,
): StatCard[] {
  const node = nodeLabel ? { tag: t('monitorStr.nodeTag', nodeLabel) } : {}
  const ratio = (name: 'cpu' | 'mem', label: string, shown: { value: string; sub: string } | null): StatCard => ({
    name,
    label,
    ...(shown ?? { value: DASH, busy: !failed }),
    ...node,
  })
  const usage = disk && Number.isFinite(disk.percent) ? disk : null
  return [
    ratio('cpu', t('monitorStr.cpuRatio'), load && { value: load.cpuRatio, sub: cpuDetail(load, t) }),
    ratio('mem', t('monitorStr.memUse'), load && { value: load.memRatio, sub: memDetail(load, t) }),
    {
      name: 'disk',
      label: t('monitorStr.diskUse'),
      value: usage ? `${usage.percent.toFixed(2)}%` : DASH,
      sub: usage ? memDetail({ usedMemory: usage.used, totalMemorySize: usage.total }, t) : t('commonStr.noData'),
      ...node,
    },
  ]
}
