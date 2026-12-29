import { expect, it } from 'vitest'
import { directCounts, haRowState, nginxState, rowActions, statusState } from './rows'
import type { RemoteRow } from './types'

const row: RemoteRow = { id: 's', type: 0, parentId: 'g', protocol: 'http', ip: 'localhost',
  port: 80, descr: '', version: 'v', system: '', monitor: 0, select: false, nginx: null, status: 1 }
const ctx = { superAdmin: false, projectVersion: 'v' }

it('nginx and status states match legacy', () => {
  expect(nginxState({ ...row, nginx: 2 })).toEqual({ key: 'remoteStr.unknown' })
  expect(nginxState({ ...row, nginx: 1 })).toEqual({ key: 'remoteStr.running', tone: 'success' })
  expect(nginxState({ ...row, nginx: 0 })).toEqual({ key: 'remoteStr.stopped', tone: 'danger' })
  expect(nginxState(row)).toBeNull()
  expect(statusState(row)).toEqual({ key: 'remoteStr.online', tone: 'success' })
  expect(statusState({ ...row, status: 0 })).toEqual({ key: 'remoteStr.offline', tone: 'danger' })
  expect(statusState({ ...row, status: null })).toBeNull()
})
it('change only when online and same version', () => {
  expect(rowActions(row, ctx).change).toBe(true)
  expect(rowActions({ ...row, status: 0 }, ctx).change).toBe(false)
  expect(rowActions({ ...row, version: 'old' }, ctx).change).toBe(false)
})
it('see conf only when online', () => {
  expect(rowActions({ ...row, version: 'old' }, ctx).seeConf).toBe(true)
  expect(rowActions({ ...row, status: 0 }, ctx)).toEqual({ change: false, seeConf: false, edit: true, del: true })
})
it('local row has no edit or delete', () => {
  expect(rowActions({ ...row, id: 'local' }, ctx)).toEqual({ change: true, seeConf: true, edit: false, del: false })
})
it('group actions only for super admin', () => {
  for (const superAdmin of [true, false]) {
    expect(rowActions({ ...row, type: 1 }, { ...ctx, superAdmin }))
      .toEqual({ change: false, seeConf: false, edit: superAdmin, del: superAdmin })
  }
})
it('directCounts counts direct children only', () => {
  expect(directCounts([row, { ...row, id: 'g2', type: 1 }, { ...row, id: 's2', parentId: 'g2' }], 'g'))
    .toEqual({ servers: 1, groups: 1 })
})
const haCtx = { superAdmin: true, haEnabled: false, haPeerId: '' }
it('failover entry needs super admin, a server row and a remote node', () => {
  expect(haRowState(row, haCtx)).toEqual({ ha: true, haDisabled: false, haStandby: false })
  expect(haRowState(row, { ...haCtx, superAdmin: false }).ha).toBe(false)
  expect(haRowState({ ...row, type: 1 }, haCtx).ha).toBe(false)
  expect(haRowState({ ...row, id: 'local' }, haCtx).ha).toBe(false)
})
it('failover entry stays on offline nodes', () => {
  expect(haRowState({ ...row, status: 0 }, haCtx).ha).toBe(true)
})
it('failover entry is disabled, not hidden, while a pair is active', () => {
  expect(haRowState(row, { ...haCtx, haEnabled: true })).toMatchObject({ ha: true, haDisabled: true })
})
it('only the peer row is the standby', () => {
  const ctx = { ...haCtx, haEnabled: true, haPeerId: 's' }
  expect(haRowState(row, ctx).haStandby).toBe(true)
  expect(haRowState({ ...row, id: 's2' }, ctx).haStandby).toBe(false)
  expect(haRowState({ ...row, id: '' }, { ...ctx, haPeerId: '' }).haStandby).toBe(false)
})
