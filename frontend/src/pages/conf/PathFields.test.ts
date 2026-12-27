/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import PathFields from './PathFields.vue'

const modelValue = { nginxPath: '/old', nginxExe: 'nginx', nginxDir: '' }
const show = ['nginxExe', 'nginxDir', 'nginxPath'] as (keyof typeof modelValue)[]
function fields(invalid: typeof show = [], canWrite = true) {
  return mount(PathFields, { props: { modelValue, invalid, show, canWrite }, global: { stubs: { ServerFilePicker: true } } })
}
it('labels with for and required marks', () => {
  const w = fields()
  for (const key of show) {
    const label = w.get('label[for=conf-' + key + ']')
    expect(label.text()).toContain(key === 'nginxPath' ? 'confStr.target' : 'confStr.' + key)
    expect(label.text().includes('*')).toBe(key !== 'nginxDir')
    expect(w.get('#conf-' + key).element.tagName).toBe('INPUT')
  }
})
it('pick buttons focusable with selectPath label', () => {
  const w = fields()
  for (const key of show) {
    const btn = w.get('button[data-action=pick-' + key + ']')
    expect(btn.attributes('aria-label')).toBe('commonStr.selectPath')
    expect((btn.element as HTMLButtonElement).tabIndex).toBe(0)
  }
})
it('invalid shows nginxPathInvalid under field', () => {
  const w = fields(['nginxExe'])
  const input = w.get('#conf-nginxExe')
  expect(w.get('[id="' + input.attributes('aria-describedby') + '"]').text()).toBe('confStr.nginxPathInvalid')
  expect(w.get('#conf-nginxDir').attributes('aria-describedby')).toBeUndefined()
})
it('each invalid field shows its own message', () => {
  const w = fields(['nginxExe', 'nginxPath'])
  for (const key of ['nginxExe', 'nginxPath'] as const) {
    const input = w.get('#conf-' + key)
    expect(w.get('[id="' + input.attributes('aria-describedby') + '"]').text()).toBe('confStr.nginxPathInvalid')
  }
  expect(w.get('#conf-nginxDir').attributes('aria-describedby')).toBeUndefined()
  expect(w.find('#conf-error-nginxDir').exists()).toBe(false)
})
it('typing emits input', async () => {
  const w = fields()
  await w.get('#conf-nginxExe').setValue('exe')
  const updated = { ...modelValue, nginxExe: 'exe' }
  expect(w.emitted('input')?.[0]).toEqual([updated])
  expect(w.emitted('update:modelValue')?.[0]).toEqual([updated])
  expect(modelValue.nginxExe).toBe('nginx')
})
it('picker emits picked', async () => {
  const w = fields()
  await w.get('[data-action=pick-nginxPath]').trigger('click')
  const picker = w.getComponent(ServerFilePicker)
  expect(picker.props('open')).toBe(true)
  picker.vm.$emit('select', '/new')
  const updated = { ...modelValue, nginxPath: '/new' }
  expect(w.emitted('picked')?.[0]).toEqual(['nginxPath', updated])
  expect(w.emitted('update:modelValue')?.[0]).toEqual([updated])
})
it('read only disables inputs and pick buttons', () => {
  const w = fields([], false)
  for (const key of show) {
    expect(w.get<HTMLInputElement>('#conf-' + key).element.disabled, key).toBe(true)
    expect(w.get<HTMLButtonElement>('[data-action=pick-' + key + ']').element.disabled, key).toBe(true)
  }
  expect(w.findAll('[data-action^="pick-"]')).toHaveLength(3)
})
it('long paths and labels stay inside their column', () => {
  const style = readFileSync(resolve(process.cwd(), 'src/pages/conf/PathFields.vue'), 'utf8').split('<style scoped>')[1]
  expect(style).toMatch(/\.path-field \{[^}]*min-width: 0;/)
  expect(style).toMatch(/\.path-field label \{[^}]*font-size: 12\.5px; font-weight: 500;/)
})
