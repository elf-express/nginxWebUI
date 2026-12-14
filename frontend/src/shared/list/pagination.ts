import type { TablePaginationConfig } from 'ant-design-vue'
import { cloneVNode } from 'vue'
import { t } from '../i18n'

export const PAGE_SIZE_OPTIONS = ['10', '20', '30', '40', '50', '60', '70', '80', '90']

export interface PageResult<T> {
  records: T[]
  count: number
  curr: number
  limit: number
}

export function paginationOf(
  state: { curr: number; limit: number; count: number },
  onChange: (curr: number, limit: number) => void,
): TablePaginationConfig {
  return {
    current: state.curr,
    pageSize: state.limit,
    total: state.count,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    showSizeChanger: true,
    showQuickJumper: true,
    showTotal: (total) => t('pageStr.countTextStart') + total + t('pageStr.countTextEnd'),
    itemRender: ({ type, originalElement }) => {
      if (type === 'prev' || type === 'next') {
        return cloneVNode(originalElement, { 'aria-label': t(`pageStr.${type}`) })
      }
      return originalElement
    },
    onChange,
  }
}
