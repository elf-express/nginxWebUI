/**
 * E-907：批次指令照送出的先後執行，本機不固定排第一。
 * 節點用本機 stub，不連真的遠端。
 */
const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';

async function post(page, path, form) {
  const res = await csrfPost(page, endpoint + '/' + path, { form });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({ success: true });
  return body.obj;
}

const test = base.extend({
  // 清理放在 fixture：測試失敗或逾時也會執行
  nodes: async ({ page }, use) => {
    await login(page);
    const servers = [];
    const ids = [];
    async function add(label) {
      const server = await startRemoteStub();
      servers.push(server);
      const { host: ip, port } = server;
      await post(page, 'addOver', {
        protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA,
        descr: 'e907-' + label + '-' + port, ip, port, parentId: '',
      });
      const { data } = await (await page.request.get(endpoint + '/allTable')).json();
      const { id } = data.find(row => row.ip === ip && row.port === port);
      ids.push(id);
      return { id, address: ip + ':' + port };
    }
    try {
      await use({ add });
    } finally {
      // 每一筆都試著刪，失敗的最後一起報；本體的錯誤由 Playwright 另外記錄，不會被蓋掉
      const errors = [];
      try {
        for (const id of ids) {
          await post(page, 'del', { id })
            .catch(error => errors.push(new Error('del ' + id + ': ' + error.message, { cause: error })));
        }
        if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map(error => error.message).join(' | '));
      } finally {
        await Promise.all(servers.map(server => server.close()));
      }
    }
  },
});

test('batch command runs servers in the order sent', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const b = await nodes.add('B');
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;

  // 和新增的先後相反，本機放中間
  const output = await post(page, 'cmdOver', { remoteId: [b.id, 'local', a.id].join(','), cmd: 'check' });
  const names = [...output.matchAll(/<span class='blue'>(.*?)> <\/span>/g)].map(match => match[1]);
  expect(names).toEqual([b.address, messages['remoteStr.local'], a.address]);
  for (const { address } of [a, b]) expect(output).toContain(address + '> </span>ok<br>');
});
