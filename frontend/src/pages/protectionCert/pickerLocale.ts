import { antLocaleOf } from '../../shared/antLocale'

type PickerLocale = NonNullable<ReturnType<typeof antLocaleOf>['DatePicker']>

/**
 * 日期選擇器的語系。antd 的中文語系沒帶星期與月份名稱，會退回英文，這裡以 Intl 補上；英文不動。
 * 固定用 UTC 的日期產生，不受使用者時區影響。
 */
export function pickerLocaleOf(lang: string): PickerLocale {
  const base = antLocaleOf(lang).DatePicker!
  if (lang === 'en_US') return base
  const tag = lang === 'zh_TW' ? 'zh-TW' : 'zh-CN'
  const names = (count: number, options: Intl.DateTimeFormatOptions, dateOf: (i: number) => number) => {
    const format = new Intl.DateTimeFormat(tag, { ...options, timeZone: 'UTC' })
    return Array.from({ length: count }, (_, i) => format.format(dateOf(i)))
  }
  return {
    ...base,
    lang: {
      ...base.lang,
      // 2023-01-01 是星期日；索引 0 要是星期日
      shortWeekDays: names(7, { weekday: 'narrow' }, (i) => Date.UTC(2023, 0, 1 + i)),
      shortMonths: names(12, { month: 'short' }, (i) => Date.UTC(2023, i, 1)),
    },
  }
}
