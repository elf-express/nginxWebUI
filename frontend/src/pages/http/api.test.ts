import { expect, it, vi } from 'vitest'
import { get, post, postRaw } from '../../shared/http'
import * as api from './api'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn(), postRaw: vi.fn() }))
it('fetchDetail returns undefined when obj missing', async () => {
  expect(await api.fetchDetail('a')).toBeUndefined()
  expect(get).toHaveBeenCalledWith('/adminPage/http/detail', { id: 'a' })
  await api.fetchPageData()
  expect(get).toHaveBeenCalledWith('/adminPage/http/pageData')
})
it('saveParam sends id name value only', async () => {
  const form = { id: '', name: 'x', value: '1', enable: true }
  await api.saveParam(form)
  expect(post).toHaveBeenCalledWith('/adminPage/http/addOver', { id: '', name: 'x', value: '1' })
})
it.each([true, false])('setEnable sends 1 or 0 (%s)', async (enable) => {
  await api.setEnable('a', enable)
  expect(post).toHaveBeenCalledWith('/adminPage/http/setEnable', { id: 'a', enable: Number(enable) })
})
it('saveEnable joins ids and returns raw result', async () => {
  const res = { success: false, status: '', msg: 'error' }
  vi.mocked(postRaw).mockResolvedValue(res)
  expect(await api.saveEnable(['a', 'b'])).toBe(res)
  expect(postRaw).toHaveBeenCalledWith('/adminPage/http/saveEnable', { checkedIds: 'a,b' })
})
it('saveGuide passes params through', async () => {
  await api.saveGuide({ json: '[]' })
  expect(post).toHaveBeenCalledWith('/adminPage/http/addGiudeOver', { json: '[]' })
})
it('posts mapDetail and del with id', async () => {
  await api.fetchMapDetail('a')
  await api.removeHttp('a')
  for (const name of ['mapDetail', 'del'])
    expect(post).toHaveBeenCalledWith('/adminPage/http/' + name, { id: 'a' })
})
