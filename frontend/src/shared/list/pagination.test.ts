import { expect, it, vi } from 'vitest'
import { h } from 'vue'
import { setMessages } from '../i18n'
import { paginationOf } from './pagination'

it('paginationOf maps state and size options', () => {
  setMessages({ 'pageStr.countTextStart': '共', 'pageStr.countTextEnd': '筆' })
  const change = vi.fn()
  const config = paginationOf({ curr: 2, limit: 10, count: 58 }, change)
  expect(config).toMatchObject({
    current: 2, pageSize: 10, total: 58, showSizeChanger: true, showQuickJumper: true,
    pageSizeOptions: ['10', '20', '30', '40', '50', '60', '70', '80', '90'],
  })
  expect(config.showTotal!(58, [11, 20])).toBe('共58筆')
  config.onChange!(3, 20)
  expect(change).toHaveBeenCalledWith(3, 20)
})

it('labels the previous and next buttons with the active language', () => {
  setMessages({ 'pageStr.prev': '上一頁', 'pageStr.next': '下一頁' })
  const { itemRender } = paginationOf({ curr: 2, limit: 10, count: 58 }, vi.fn())
  const button = h('button', { type: 'button', tabindex: -1 })
  expect(itemRender!({ page: 1, type: 'prev', originalElement: button }).props)
    .toEqual({ type: 'button', tabindex: -1, 'aria-label': '上一頁' })
  expect(itemRender!({ page: 3, type: 'next', originalElement: button }).props)
    .toEqual({ type: 'button', tabindex: -1, 'aria-label': '下一頁' })
  const page = h('a', '2')
  expect(itemRender!({ page: 2, type: 'page', originalElement: page })).toBe(page)
})
