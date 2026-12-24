import { beforeAll, afterAll, expect, it } from 'vitest'
import {
  DNS_PROVIDERS, HW_PLACEHOLDER, PASSWORD_FIELDS, SECRET_FIELDS, certDomainLabel, certFormFromDetail, certFormParams, certRowActions,
  certTypeKey, dnsProviderLabel, emptyCertForm, formatCertTime, secretPlaceholder, toMillisParam, validateCertForm, withKey, withPem,
  type CertFormState,
} from './certForm'
import { setMessages } from '../../shared/i18n'
import type { CertRow } from './types'

const tz = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'Asia/Taipei'
  setMessages({})
})
afterAll(() => {
  if (tz === undefined) delete process.env.TZ
  else process.env.TZ = tz
})

const row = (extra: Partial<CertRow> = {}): CertRow => ({
  id: 'c1', domain: 'a.com', type: 0, encryption: 'RSA', dnsType: 'ali', pem: '/cert/a/fullchain.pem', key: '/cert/a/a.key',
  ...Object.fromEntries(SECRET_FIELDS.map((f) => [`${f}Set`, false])), ...extra,
} as CertRow)
const form = (extra: Partial<CertFormState> = {}) => {
  const { state, meta } = emptyCertForm()
  return { state: { ...state, domain: 'a.com', ...extra }, meta }
}
const check = ({ state, meta }: ReturnType<typeof form>) => validateCertForm(state, meta)

it('providers order and fields', () => {
  expect(DNS_PROVIDERS.map((p) => [p.value, p.labelKey ?? p.label])).toEqual([
    ['ali', 'certStr.aliDns'], ['dp', 'certStr.dnsPod'], ['tencent', 'certStr.tencent'], ['cf', 'Cloudflare Global'],
    ['cfToken', 'Cloudflare Token'], ['gd', 'Godaddy'], ['hw', 'certStr.huawei'], ['aws', 'certStr.aws'], ['ipv64', 'IPv64'],
  ])
  const fields = DNS_PROVIDERS.flatMap((p) => p.fields)
  expect(fields.map((f) => [f.name, f.label])).toEqual([
    ['aliKey', 'Ali_Key'], ['aliSecret', 'Ali_Secret'], ['dpId', 'DP_Id'], ['dpKey', 'DP_Key'],
    ['tencentSecretId', 'Tencent_SecretId'], ['tencentSecretKey', 'Tencent_SecretKey'], ['cfEmail', 'CF_Email'], ['cfKey', 'CF_Key'],
    ['cfToken', 'CF_Token'], ['cfAccountId', 'CF_Account_ID'], ['cfZoneId', 'CF_Zone_ID'], ['gdKey', 'GD_Key'], ['gdSecret', 'GD_Secret'],
    ['hwUsername', 'HW_Username'], ['hwPassword', 'HW_Password'], ['hwDomainName', 'HW_DomainName'],
    ['awsAccessKeyId', 'aws_access_key_id'], ['awsSecretAccessKey', 'aws_secret_access_key'], ['ipv64Token', 'IPv64_Token'],
  ])
  expect(fields.filter((f) => !f.required).map((f) => f.name)).toEqual(['cfAccountId', 'cfZoneId'])
  expect(fields.filter((f) => f.required).map((f) => f.name)).toEqual([...SECRET_FIELDS])
  expect(PASSWORD_FIELDS).toEqual([
    'aliSecret', 'dpKey', 'tencentSecretKey', 'cfKey', 'cfToken', 'gdSecret', 'hwPassword', 'awsSecretAccessKey', 'ipv64Token',
  ])
})

it('empty form defaults', () => {
  const { state, meta } = emptyCertForm()
  const { secrets, ...rest } = state
  expect(rest).toEqual({
    id: '', cloneFrom: '', domain: '', type: '2', encryption: 'RSA', dnsType: 'ali', cfAccountId: '', cfZoneId: '',
    pem: '', key: '', pemLabel: '', keyLabel: '', makeTime: '', endTime: '',
  })
  expect(Object.keys(secrets)).toHaveLength(17)
  expect(new Set(Object.values(secrets))).toEqual(new Set(['']))
  expect(meta).toMatchObject({ mode: 'add', lockDomain: false, lockTypeAndEncryption: false })
  expect(Object.keys(meta.secretSet)).toHaveLength(17)
  expect(Object.values(meta.secretSet).some(Boolean)).toBe(false)
})

it('edit from detail locks and labels', () => {
  const { state, meta } = certFormFromDetail(row({
    encryption: 'ECC', dnsType: 'cfToken', cfAccountId: 'acc', cfZoneId: 'zone', cfTokenSet: true, makeTime: 1766034123123, endTime: null,
  }), 'edit')
  expect(state).toMatchObject({
    id: 'c1', cloneFrom: '', domain: 'a.com', type: '0', encryption: 'ECC', dnsType: 'cfToken', cfAccountId: 'acc', cfZoneId: 'zone',
    pem: '/cert/a/fullchain.pem', key: '/cert/a/a.key', pemLabel: 'fullchain.pem', keyLabel: 'a.key',
    makeTime: '2025-12-18 13:02:03', endTime: '',
  })
  expect(new Set(Object.values(state.secrets))).toEqual(new Set(['']))
  expect(meta).toMatchObject({ mode: 'edit', lockDomain: true, lockTypeAndEncryption: true })
  expect(Object.entries(meta.secretSet).filter(([, set]) => set)).toEqual([['cfToken', true]])

  const bare = certFormFromDetail(row({ domain: null, encryption: null, dnsType: null, type: 2, pem: null, key: null }), 'edit')
  expect(bare.state).toMatchObject({ domain: '', type: '2', encryption: 'RSA', dnsType: 'ali', pem: '', key: '', pemLabel: '', keyLabel: '', cfAccountId: '', cfZoneId: '' })
  expect(bare.meta).toMatchObject({ lockDomain: true, lockTypeAndEncryption: false })
  // 只有其中一個也不鎖；沒有 type 的舊資料用新增的預設值
  expect(certFormFromDetail(row({ key: '' }), 'edit').meta.lockTypeAndEncryption).toBe(false)
  expect(certFormFromDetail(row({ type: null }), 'edit').state.type).toBe('2')
})

it('clone clears id pem key times', () => {
  const { state, meta } = certFormFromDetail(row({ makeTime: 1, endTime: 2, aliKeySet: true, cfAccountId: 'acc' }), 'clone')
  expect(state).toMatchObject({
    id: '', cloneFrom: 'c1', domain: 'a.com', type: '0', dnsType: 'ali', cfAccountId: 'acc',
    pem: '', key: '', pemLabel: '', keyLabel: '', makeTime: '', endTime: '',
  })
  expect(meta).toMatchObject({ mode: 'clone', lockDomain: false, lockTypeAndEncryption: false })
  expect(meta.secretSet.aliKey).toBe(true)
})

it('validate order', () => {
  expect(check(form({ domain: '', type: '0' }))).toBe('certStr.error1')
  expect(check(form())).toBeNull()
  const ali = form({ type: '0' })
  expect(check(ali)).toBe('commonStr.IncompleteEntry')
  ali.meta.secretSet.aliKey = true
  expect(check(ali)).toBe('commonStr.IncompleteEntry')
  ali.meta.secretSet.aliSecret = true
  expect(check(ali)).toBeNull()
  ali.state.dnsType = 'gd'
  expect(check(ali)).toBe('commonStr.IncompleteEntry')
  ali.state.secrets.gdKey = 'k'
  ali.state.secrets.gdSecret = 's'
  expect(check(ali)).toBeNull()
  expect(check(form({ type: '0', dnsType: 'tencent' }))).toBe('commonStr.IncompleteEntry')
  const token = form({ type: '0', dnsType: 'cfToken' })
  token.state.secrets.cfToken = 'x'
  expect(check(token)).toBeNull()
  expect(check(form({ type: '1' }))).toBe('commonStr.IncompleteEntry')
  expect(check(form({ type: '1', pem: '/a' }))).toBe('commonStr.IncompleteEntry')
  expect(check(form({ type: '1', key: '/a' }))).toBe('commonStr.IncompleteEntry')
  expect(check(form({ type: '1', pem: '/a', key: '/a' }))).toBe('certStr.error5')
  expect(check(form({ type: '1', pem: '/a', key: '/b' }))).toBeNull()
})

it('params include hidden fields and omit locked', () => {
  const keys = [
    'id', 'cloneFrom', 'domain', 'type', 'encryption', 'dnsType', ...SECRET_FIELDS, 'cfAccountId', 'cfZoneId', 'pem', 'key', 'makeTime', 'endTime',
  ]
  const add = form()
  const params = certFormParams(add.state, add.meta)
  expect(Object.keys(params).sort()).toEqual([...keys].sort())
  expect(keys).toHaveLength(29)
  expect(params).toMatchObject({ id: '', domain: 'a.com', type: '2', encryption: 'RSA', dnsType: 'ali', aliKey: '', pem: '', makeTime: '' })

  const locked = certFormFromDetail(row(), 'edit')
  expect(Object.keys(certFormParams(locked.state, locked.meta)).sort())
    .toEqual(keys.filter((k) => !['domain', 'type', 'encryption'].includes(k)).sort())
  const pending = certFormFromDetail(row({ pem: null, key: null }), 'edit')
  expect(Object.keys(certFormParams(pending.state, pending.meta)).sort()).toEqual(keys.filter((k) => k !== 'domain').sort())

  const clone = certFormFromDetail(row({ aliKeySet: true, aliSecretSet: true }), 'clone')
  const sent = certFormParams(clone.state, clone.meta)
  expect(sent).toMatchObject({ id: '', cloneFrom: 'c1', domain: 'a.com' })
  expect(SECRET_FIELDS.map((f) => sent[f])).toEqual(SECRET_FIELDS.map(() => ''))
})

it('edit time round trip matches legacy', () => {
  const { state, meta } = certFormFromDetail(row({ type: 1, makeTime: 1766034123123, endTime: 1766034123999 }), 'edit')
  expect(state.makeTime).toBe('2025-12-18 13:02:03')
  const params = certFormParams(state, meta)
  expect(params).toMatchObject({ makeTime: '1766034123000', endTime: '1766034123000' })
  expect(params.makeTime).toBe(String(new Date(state.makeTime).getTime()))
  expect([formatCertTime(null), formatCertTime(undefined), toMillisParam('')]).toEqual(['', '', ''])
  expect(formatCertTime(new Date(2025, 0, 2, 3, 4, 5).getTime())).toBe('2025-01-02 03:04:05')
})

it('resubmit keeps same millis', () => {
  const { state, meta } = certFormFromDetail(row({ type: 1, makeTime: 1766034123123, endTime: 1766034123999 }), 'edit')
  const before = structuredClone(state)
  expect(certFormParams(state, meta)).toEqual(certFormParams(state, meta))
  expect(state).toEqual(before)
})

it('pem change in edit clears times', () => {
  const edit = certFormFromDetail(row({ type: 1, makeTime: 1, endTime: 2 }), 'edit')
  const before = structuredClone(edit.state)
  expect(withPem(edit.state, '/n.pem', 'n.pem', edit.meta)).toEqual({ ...before, pem: '/n.pem', pemLabel: 'n.pem', makeTime: '', endTime: '' })
  expect(withKey(edit.state, '/n.key', 'n.key')).toEqual({ ...before, key: '/n.key', keyLabel: 'n.key' })
  expect(edit.state).toEqual(before)
  const add = form({ type: '1', makeTime: '2025-01-01 00:00:00', endTime: '2026-01-01 00:00:00' })
  expect(withPem(add.state, '/n.pem', 'n.pem', add.meta)).toEqual({ ...add.state, pem: '/n.pem', pemLabel: 'n.pem' })
})

it('labels and actions', () => {
  expect(certDomainLabel(row())).toBe('a.com(RSA)')
  expect(certDomainLabel(row({ type: 2, encryption: 'ECC' }))).toBe('a.com(ECC)')
  expect(certDomainLabel(row({ encryption: null }))).toBe('a.com(RSA)')
  expect(certDomainLabel(row({ type: 1 }))).toBe('a.com')
  expect(certDomainLabel(row({ type: 1, domain: null }))).toBe('')
  expect(dnsProviderLabel(row({ dnsType: 'cf' }))).toBe('Cloudflare Global')
  expect(dnsProviderLabel(row({ dnsType: 'ali' }))).toBe('certStr.aliDns')
  expect(dnsProviderLabel(row({ dnsType: null }))).toBe('')
  expect(dnsProviderLabel(row({ type: 2 }))).toBe('')
  expect([0, 1, 2, null].map(certTypeKey)).toEqual(['certStr.byApply', 'certStr.manualUp', 'certStr.byDns', ''])

  const shown = (r: CertRow, superAdmin = true) =>
    Object.entries(certRowActions(r, superAdmin)).filter(([, on]) => on).map(([name]) => name).sort()
  expect(shown(row({ pem: null, key: null }))).toEqual(['apply', 'clone', 'del', 'edit'])
  expect(shown(row({ pem: '', key: '' }))).toEqual(['apply', 'clone', 'del', 'edit'])
  expect(shown(row())).toEqual(['clone', 'del', 'download', 'edit', 'renew'])
  expect(shown(row({ key: null }))).toEqual(['clone', 'del', 'edit', 'renew'])
  expect(shown(row({ type: 2 }))).toEqual(['clone', 'del', 'download', 'edit', 'hostRecords', 'renew'])
  expect(shown(row({ type: 1 }))).toEqual(['clone', 'del', 'download', 'edit'])
  expect(shown(row({ type: 2 }), false)).toEqual(['edit'])
})

it('secret placeholders', () => {
  expect(HW_PLACEHOLDER).toBe('hw_xxxxxxxxxxxxxxx_xx')
  expect(SECRET_FIELDS.filter((f) => secretPlaceholder(f, false) === HW_PLACEHOLDER)).toEqual(['hwUsername', 'hwDomainName'])
  expect(secretPlaceholder('aliKey', false)).toBe('')
  expect(secretPlaceholder('hwUsername', true)).toBe('certStr.secretSet')
})
