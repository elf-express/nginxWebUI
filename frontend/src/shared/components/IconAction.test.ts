import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DeleteOutlined } from '@ant-design/icons-vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { Tooltip } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import IconAction from './IconAction.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  document.body.innerHTML = ''
})

// jsdom 不排版，寫在 <style> 的數值直接讀原始檔（工作目錄是 frontend）
const style = readFileSync(resolve(process.cwd(), 'src/shared/components/IconAction.vue'), 'utf8').split('<style')[1] ?? ''
const show = (props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}) =>
  mount(IconAction, { props: { icon: DeleteOutlined, label: 'Delete', ...props }, attrs, attachTo: document.body })
const tip = () => document.querySelector('.ant-tooltip:not(.ant-tooltip-hidden)')?.textContent

it('row actions are 30px icon buttons with tooltips', () => {
  const wrapper = show()
  const button = wrapper.get('button')
  expect(button.attributes('type')).toBe('button')
  expect(button.attributes('aria-label')).toBe('Delete')
  expect(button.attributes('title')).toBeUndefined()
  expect(button.text()).toBe('')
  expect(button.get('.anticon-delete').attributes('aria-hidden')).toBe('true')
  expect(wrapper.getComponent(Tooltip).props()).toMatchObject({ title: 'Delete', trigger: ['hover', 'focus'] })
  expect(style).toMatch(/\.ant-btn\.icon-action \{[^}]*\bflex: none;[^}]*\bwidth: 30px;[^}]*\bheight: 30px;[^}]*\bborder-radius: 6px;[^}]*\bfont-size: 15px;/)
  // antd 會把只有圖示的按鈕內容放大 1.143 倍，不取消就不是 15px
  expect(style).toMatch(/> span\) \{ transform: none; \}/)
})

it.each(['mouseenter', 'focus'])('tooltip shows the label on %s', async (event) => {
  const wrapper = show()
  expect(tip()).toBeUndefined()
  await wrapper.get('button').trigger(event)
  await vi.waitFor(() => expect(tip()).toBe('Delete'))
})

// 停用時 antd 會多包一層、按鈕換成新的，舊按鈕收不到 mouseleave，提示會一直留在畫面上
it.each([[false, true], [true, false]])('tooltip closes when disabled turns %s to %s', async (from, to) => {
  const wrapper = show({ disabled: from })
  await (from ? wrapper.get('.ant-tooltip-disabled-compatible-wrapper') : wrapper.get('button')).trigger('mouseenter')
  await vi.waitFor(() => expect(tip()).toBe('Delete'))
  await wrapper.setProps({ disabled: to })
  await vi.waitFor(() => expect(tip()).toBeUndefined())
})

it('attributes land on the button and click is emitted once', async () => {
  const wrapper = show({}, { 'data-action': 'del' })
  expect(wrapper.findAll('[data-action=del]').map(el => el.element.tagName)).toEqual(['BUTTON'])
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('click')).toEqual([[]])
})

it('danger is off by default', () => {
  expect(show().get('button').classes()).not.toContain('ant-btn-dangerous')
  expect(show({ danger: true }).get('button').classes()).toContain('ant-btn-dangerous')
})

it('disabled button is faded to 32% and does not emit', async () => {
  const wrapper = show({ disabled: true })
  const button = wrapper.get<HTMLButtonElement>('button')
  expect(button.element.disabled).toBe(true)
  button.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(wrapper.emitted('click')).toBeUndefined()
  expect(style).toMatch(/\.icon-action:disabled \{ opacity: 0?\.32; \}/)
})

it('loading button shows the spinner and does not emit', async () => {
  const wrapper = show({ loading: true })
  expect(wrapper.get('button').classes()).toContain('ant-btn-loading')
  expect(wrapper.find('.anticon-loading').exists()).toBe(true)
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('click')).toBeUndefined()
})
