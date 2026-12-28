/**
 * E-907：遠端伺服器頁「批次指令」照勾選的先後送出與執行，本機不固定排第一。
 * 節點用本機 stub，不連真的遠端。
 */
const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';
const GROUP = 'e907-G';

async function post(page, path, form) {
  const res = await csrfPost(page, endpoint + '/' + path, { form });
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ success: true });
}

const test = base.extend({
  // 清理放在 fixture：測試失敗或逾時也會執行
  nodes: async ({ page }, use) => {
    await login(page);
    const servers = [];
    const ids = [];
    const groups = [];
    const findId = async match => (await (await page.request.get(endpoint + '/allTable')).json()).data.find(match).id;
    async function group(name) {
      await post(page, 'addGroupOver', { name, parentId: '' });
      const id = await findId(row => row.type === 1 && row.descr === name);
      groups.push(id);
      return id;
    }
    async function add(label, parentId = '') {
      const server = await startRemoteStub();
      servers.push(server);
      const { host: ip, port } = server;
      const descr = 'e907-' + label + '-' + port;
      await post(page, 'addOver', {
        protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA, descr, ip, port, parentId,
      });
      const id = await findId(row => row.ip === ip && row.port === port);
      ids.push(id);
      return { id, descr, address: ip + ':' + port };
    }
    try {
      await use({ add, group });
    } finally {
      // 每一筆都試著刪，失敗的最後一起報；本體的錯誤由 Playwright 另外記錄，不會被蓋掉
      const errors = [];
      const remove = (path, id) => post(page, path, { id })
        .catch(error => errors.push(new Error(path + ' ' + id + ': ' + error.message, { cause: error })));
      try {
        for (const id of ids) await remove('del', id);
        for (const id of groups) await remove('delGroup', id);
        if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map(error => error.message).join(' | '));
      } finally {
        await Promise.all(servers.map(server => server.close()));
      }
    }
  },
});

test('batch command runs servers in tick order', async ({ page, nodes }) => {
  const g = await nodes.group(GROUP);
  const b = await nodes.add('B', g);
  const c = await nodes.add('C', g);
  const a = await nodes.add('A');
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const local = messages['remoteStr.local'];

  await page.goto(endpoint);
  const loaded = page.waitForResponse('**/adminPage/remote/getCmdRemote');
  await page.locator('.spa-toolbar [data-action="cmd"]').click();
  const tree = (await (await loaded).json()).obj;
  const inGroup = tree.find(node => node.value === g).children.map(node => node.value);

  const modal = page.locator('.ant-modal-content:visible').filter({ has: page.locator('#cmd-servers') });
  // 點選擇框的左上角：點中央可能按到已選標籤的移除鈕（同 74）
  await modal.locator('.ant-select:has(#cmd-servers) .ant-select-selector').click({ position: { x: 4, y: 4 } });
  const dropdown = page.locator('.ant-select-dropdown:visible');
  // 最後兩步取消本機再勾回來，本機要排到最後
  for (const [label, checked] of [[a.descr, true], [local, true], [GROUP, true], [local, false], [local, true]]) {
    const box = dropdown.locator('.ant-select-tree-treenode').filter({ hasText: label }).locator('.ant-select-tree-checkbox');
    await box.click();
    // 標籤換行會讓下拉移位，確認這一下生效再點下一個
    await (checked ? expect(box) : expect(box).not).toHaveClass(/ant-select-tree-checkbox-checked/);
  }
  await modal.locator('.ant-modal-title').click();
  await expect(dropdown).toHaveCount(0);
  await modal.locator('.ant-select:has(#cmd-select)').click();
  await dropdown.getByText(messages['remoteStr.check'], { exact: true }).click();
  await expect(dropdown).toHaveCount(0);

  const sent = page.waitForRequest('**/adminPage/remote/cmdOver');
  await modal.locator('.ant-modal-footer .ant-btn-primary').click();
  const form = new URLSearchParams((await sent).postData());
  expect(form.getAll('remoteId')).toEqual([a.id, ...inGroup, 'local']);
  expect(form.get('cmd')).toBe('check');

  const lines = page.locator('.command-output > div:has(.command-output-em)');
  await expect(lines).toHaveCount(4);
  await expect(lines).toHaveText([
    a.address + '> ok',
    ...inGroup.map(id => [b, c].find(node => node.id === id).address + '> ok'),
    new RegExp('^\\s*' + local + '>\\s*\\S+'),
  ]);
});
