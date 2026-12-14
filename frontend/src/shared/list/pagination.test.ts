import { expect, it, vi } from 'vitest'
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
