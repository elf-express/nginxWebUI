import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ResultDialog from './ResultDialog.vue'
import DiagCards from './DiagCards.vue'
import NginxResultView from '../../shared/components/NginxResultView.vue'
import { Modal } from 'ant-design-vue'
const raw = 'unknown directive "x"'
function show(showAiFix = false) {
  return mount(ResultDialog, { props: { open: true, raw, showAiFix }, global: { stubs: {
    AModal: { template: '<div><slot/><slot name="footer"/></div>', props: ['maskClosable'] },
    NginxResultView: true, DiagCards: true,
  } } })
}
it('passes raw and matches and stays until closed', () => {
  const w = show()
  expect(w.getComponent(NginxResultView).props('raw')).toBe(raw)
  expect(w.getComponent(DiagCards).props('matches')[0]?.detail).toBe('x')
  expect(w.getComponent(Modal).props('maskClosable')).toBe(false)
  expect(w.find('[data-action=ai-fix]').exists()).toBe(false)
})
it('ai click emits and closes', async () => {
  const w = show(true)
  await w.get('[data-action=ai-fix]').trigger('click')
  expect(w.emitted('aiFix')).toHaveLength(1)
  expect(w.emitted('close')).toHaveLength(1)
})
