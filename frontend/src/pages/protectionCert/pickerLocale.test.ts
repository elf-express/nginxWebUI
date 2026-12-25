import enUS from 'ant-design-vue/es/locale/en_US'
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import zhTW from 'ant-design-vue/es/locale/zh_TW'
import { mount } from '@vue/test-utils'
import { DatePicker } from 'ant-design-vue'
import { afterEach, expect, it, vi } from 'vitest'
import { pickerLocaleOf } from './pickerLocale'

afterEach(() => { vi.unstubAllGlobals() })

it.each([
  ['zh_TW', zhTW],
  ['zh_CN', zhCN],
  ['zh', zhCN],
  ['', zhCN],
])('chinese week and month names (%s)', (lang, ant) => {
  const locale = pickerLocaleOf(lang)
  expect(locale.lang.shortWeekDays).toEqual(['日', '一', '二', '三', '四', '五', '六'])
  expect(locale.lang.shortMonths).toEqual(['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'])
  expect(locale).toMatchObject(ant.DatePicker!)
  // 不改到共用的語系物件
  expect(ant.DatePicker!.lang.shortWeekDays).toBeUndefined()
})

it('english stays as is', () => {
  expect(pickerLocaleOf('en_US')).toBe(enUS.DatePicker)
})

const zhWeek = ['日', '一', '二', '三', '四', '五', '六']
const zhMonths = Array.from({ length: 12 }, (_, i) => `${i + 1}月`)
it.each([
  ['zh_TW', zhWeek, zhMonths],
  ['zh_CN', zhWeek, zhMonths],
  ['en_US', ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']],
])('panel shows week from sunday and twelve months (%s)', (lang, week, months) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const panel = (picker: 'date' | 'month', cells: string) => {
    const w = mount(DatePicker, {
      props: { open: true, picker, value: '2026-12-15', valueFormat: 'YYYY-MM-DD', locale: pickerLocaleOf(lang) }, attachTo: document.body,
    })
    const texts = [...document.querySelectorAll(`.ant-picker-dropdown ${cells}`)].map((el) => el.textContent)
    w.unmount()
    return texts
  }
  expect(panel('date', 'thead th')).toEqual(week)
  expect(panel('month', 'td.ant-picker-cell')).toEqual(months)
})
