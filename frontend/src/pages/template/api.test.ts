import { beforeEach, expect, it, vi } from 'vitest'
import { get, post } from '../../shared/http'
import { fetchAllowedDefs, fetchDetail, fetchPageData, removeTemplates, saveTemplate } from './api'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

it('calls the template endpoints', async () => {
  await fetchPageData()
  expect(get).toHaveBeenLastCalledWith('/adminPage/template/pageData')
  await fetchDetail('a&b')
  expect(get).toHaveBeenLastCalledWith('/adminPage/template/detail', { id: 'a&b' })
  await fetchAllowedDefs(['if', 'add_header'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/template/allowedDefs', { paramJson: '[{"name":"if"},{"name":"add_header"}]' })
  await saveTemplate({ id: '', name: 'n', groupName: 'g', def: 'http', paramJson: '[]', extra: 'x' } as never)
  expect(post).toHaveBeenLastCalledWith('/adminPage/template/addOver', { id: '', name: 'n', groupName: 'g', def: 'http', paramJson: '[]' })
  await removeTemplates(['a', 'b'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/template/del', { id: 'a,b' })
})
