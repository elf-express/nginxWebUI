import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { Modal } from 'ant-design-vue'
import { okLabel } from '../../shared/okLabel'
import CmdResultModal from './CmdResultModal.vue'

function show() {
  return mount(CmdResultModal, {
    props: { open: true, text: 'test' },
    global: { stubs: { AModal: { template: '<div><slot/><footer><slot name="footer"/></footer></div>' } } },
  })
}
it('title and single ok button', () => {
  const w = show()
  expect(w.getComponent(Modal).attributes('title')).toBe('remoteStr.cmdOver')
  expect(w.findAll('footer button').map(b => b.text())).toEqual([okLabel()])
  expect(w.get('.command-output').text()).toBe('test')
})
it('ok esc and x emit close', async () => {
  const w = show()
  await w.get('button').trigger('click')
  const modal = w.getComponent(Modal)
  expect(modal.attributes('keyboard')).toBe('true')
  modal.vm.$emit('cancel', new KeyboardEvent('keydown', { key: 'Escape' }))
  modal.vm.$emit('cancel', new MouseEvent('click'))
  expect(w.emitted('close')).toHaveLength(3)
})
it('escaped local and node mix', () => {
  const local = "<span class='blue'>nginx -t -c /h/temp/nginx.conf</span><br>Verify FAIL<br>nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;<br>"
  const node = "<span class='blue'>10.0.0.2:8080> </span><span class='blue'>nginx -t</span><br>Verify success<br>ok<br>"
  const w = mount(CmdResultModal, {
    props: { open: true, text: "<span class='blue'>本機> </span>" + local + '<br>' + node },
    global: { stubs: { AModal: { template: '<div><slot/><footer><slot name="footer"/></footer></div>' } } },
  })
  const out = w.get('.command-output')
  expect(out.text()).toContain('unknown directive "foo" <img src=x onerror=window.__x=1>')
  expect(out.text()).toContain('Verify success')
  expect(out.text()).not.toContain('&lt;')
  expect(out.text()).not.toContain('&quot;')
  expect(out.find('img').exists()).toBe(false)
  expect(w.findAll('.command-output-em').map(e => e.element.textContent)).toEqual(['本機> ', 'nginx -t -c /h/temp/nginx.conf', '10.0.0.2:8080> ', 'nginx -t'])
})
