import { beforeEach, expect, it, vi } from 'vitest'
import { get, getJson, getText, post } from '../../shared/http'
import { NO_GROUP_VALUE } from '../../shared/tree'
import * as api from './api'
import type { ServerForm } from './types'

vi.mock('../../shared/http', () => ({ get: vi.fn(), getJson: vi.fn(), getText: vi.fn(), post: vi.fn() }))
beforeEach(() => vi.resetAllMocks())
const form: ServerForm = { id: 's', descr: '', protocol: 'https', ip: '::1', port: '80',
  name: 'user', pass: 'pw', parentId: NO_GROUP_VALUE }

it('fetchRows reads data from allTable', async () => {
  vi.mocked(getJson).mockResolvedValue({ code: 0, data: [{ id: 'a' }] })
  expect(await api.fetchRows()).toEqual([{ id: 'a' }])
  expect(getJson).toHaveBeenCalledWith('/adminPage/remote/allTable')
})
it('readLocalConf uses getText', async () => {
  vi.mocked(getText).mockResolvedValue('conf')
  expect(await api.readLocalConf()).toBe('conf')
  expect(getText).toHaveBeenCalledWith('/adminPage/remote/readContent')
})
it('uses the matching read routes', async () => {
  await api.fetchPageData()
  await api.fetchGroupTree()
  await api.fetchGroupDetail('g')
  await api.readRemoteConf('s')
  expect(vi.mocked(get).mock.calls).toEqual([
    ['/adminPage/remote/pageData'], ['/adminPage/remote/getGroupTree'],
    ['/adminPage/remote/groupDetail', { id: 'g' }], ['/adminPage/remote/content', { id: 's' }],
  ])
})
it('setMonitor sends 1 or 0', async () => {
  await api.setMonitor('s', true)
  await api.setMonitor('s', false)
  expect(post).toHaveBeenCalledWith('/adminPage/remote/setMonitor', { id: 's', monitor: 1 })
  expect(post).toHaveBeenCalledWith('/adminPage/remote/setMonitor', { id: 's', monitor: 0 })
})
it('fetchDetail clears password', async () => {
  vi.mocked(get).mockResolvedValue({ ...form, parentId: null, port: 80, monitor: 1 })
  expect(await api.fetchDetail('s')).toEqual({ ...form, parentId: null, pass: '' })
  expect(get).toHaveBeenCalledWith('/adminPage/remote/detail', { id: 's' })
})
it('addOver sends string fields only', async () => {
  await api.addOver(form, '12', '34')
  expect(post).toHaveBeenCalledWith('/adminPage/remote/addOver', { ...form, parentId: '', code: '12', auth: '34' })
  expect(Object.values(vi.mocked(post).mock.calls[0][1]!).every(v => typeof v === 'string')).toBe(true)
})
it.each([null, NO_GROUP_VALUE])('saveGroup never sends null string for %s', async parentId => {
  await api.saveGroup({ id: '', name: 'G', parentId })
  expect(post).toHaveBeenCalledWith('/adminPage/remote/addGroupOver', { id: '', name: 'G', parentId: '' })
})
it('reads auth as a string or boolean', async () => {
  for (const auth of ['true', true, false, 'false']) {
    vi.mocked(post).mockResolvedValue({ auth })
    expect(await api.getAuth(form, '12')).toBe(String(auth) === 'true')
    expect(post).toHaveBeenCalledWith('/adminPage/remote/getAuth', { ...form, parentId: '', code: '12' })
  }
})
it('posts change and delete by id', async () => {
  await api.changeTo('local')
  await api.delRemote('s')
  await api.delGroup('g')
  expect(vi.mocked(post).mock.calls).toEqual([
    ['/adminPage/remote/change', { id: 'local' }], ['/adminPage/remote/del', { id: 's' }],
    ['/adminPage/remote/delGroup', { id: 'g' }],
  ])
})
