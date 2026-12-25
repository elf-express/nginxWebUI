import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ResultDialog from './ResultDialog.vue'
import DiagCards from './DiagCards.vue'
import NginxResultView from '../../shared/components/NginxResultView.vue'
import { Modal } from 'ant-design-vue'
const raw = 'unknown directive "x"'
function show(showAiFix = false, text = raw) {
  return mount(ResultDialog, { props: { open: true, raw: text, showAiFix }, global: { stubs: {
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
it('escaped sample still yields diagnosis', () => {
  const escaped = "<span class='blue'>nginx -t -c /h/temp/nginx.conf</span><br>Verify FAIL<br>nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;<br>"
  const w = show(false, escaped)
  expect(w.getComponent(DiagCards).props('matches')[0]?.detail).toBe('foo')
  expect(w.getComponent(NginxResultView).props('raw')).toBe(escaped)
})
