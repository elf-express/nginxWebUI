// E-527：TCP/UDP 反向代理沒有指向負載均衡時不可存檔；被引用的負載均衡不可刪除；
// 負載均衡的區塊編輯器只列 HTTP、TCP/UDP 兩種類型。
const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

async function i18n(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}
/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function spaced(text) {
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}

const HINT = /TCP\/UDP/;
const UPSTREAM_WORD = /负载均衡|負載均衡|load balancer/i;

async function openAddServer(page) {
  await page.goto('/adminPage/server');
  await page.waitForSelector('table');
  await page.getByRole('button', { name: /添加反向代理|新增反向代理/ }).click();
  await page.waitForSelector('#listen', { state: 'visible' });
}

// 共用 DB 可能已有別的 spec 建的 TCP/UDP 負載均衡，這裡把下拉選單還原成「沒有可用負載均衡」的樣子
async function chooseStreamTypeWithoutUpstream(page, proxyType) {
  await page.evaluate((type) => {
    $('#proxyType').val(String(type));
    checkProxyType(type);
    $('#proxyUpstreamId').empty().append('<option value=""></option>');
    layui.form.render();
  }, proxyType);
}

for (const [label, proxyType] of [['TCP', 1], ['UDP', 2]]) {
  test(`${label} 反向代理沒有可選的負載均衡時，提交被擋下並提示先建立 TCP/UDP 負載均衡`, async ({ page }) => {
    await login(page);
    await openAddServer(page);
    await page.locator('#listen').fill('15527');
    await chooseStreamTypeWithoutUpstream(page, proxyType);

    let saveRequests = 0;
    page.on('request', (r) => { if (r.url().includes('/adminPage/server/addOver')) saveRequests++; });
    await page.locator(".layui-layer button[onclick='addOver()']").click();

    const msg = page.locator('.layui-layer-msg');
    await expect(msg).toContainText(HINT);
    await expect(msg).toContainText(UPSTREAM_WORD);
    expect(saveRequests).toBe(0);

    await page.goto('/adminPage/server');
    await page.waitForSelector('table');
    await expect(page.locator('tr', { hasText: '15527' })).toHaveCount(0);
  });
}

test('直接呼叫 addOver：空的、不存在的、HTTP 類型的負載均衡都被拒絕且不存檔', async ({ page }) => {
  await login(page);
  const http = await (await csrfPost(page, '/adminPage/upstream/saveBlock', { form: {
    id: '', name: 'e527_http_up', proxyType: 0, rawContent: 'server 127.0.0.1:18527;', convertLegacy: false,
  } })).json();
  expect(http.success).toBeTruthy();

  try {
    for (const proxyUpstreamId of ['', 'e527-no-such-upstream', http.obj.id]) {
      const res = await (await csrfPost(page, '/adminPage/server/addOver', { form: {
        serverJson: JSON.stringify({ proxyType: 1, proxyUpstreamId, listen: '15528', enable: true }),
        serverParamJson: '[]',
        locationJson: '[]',
      } })).json();
      expect(res.success, `proxyUpstreamId=${proxyUpstreamId}`).toBeFalsy();
      expect(res.msg).toMatch(HINT);
    }
    await page.goto('/adminPage/server');
    await page.waitForSelector('table');
    await expect(page.locator('tr', { hasText: '15528' })).toHaveCount(0);
  } finally {
    await csrfPost(page, '/adminPage/upstream/del', { form: { id: http.obj.id } });
  }
});

test('被 TCP 反向代理引用的負載均衡不可刪除，提示列出引用它的反向代理；解除引用後可刪', async ({ page }) => {
  await login(page);
  const up = await (await csrfPost(page, '/adminPage/upstream/saveBlock', { form: {
    id: '', name: 'e527_stream_up', proxyType: 1, rawContent: 'server 127.0.0.1:18529;', convertLegacy: false,
  } })).json();
  expect(up.success).toBeTruthy();
  const upstreamId = up.obj.id;
  let serverId = null;

  try {
    const saved = await (await csrfPost(page, '/adminPage/server/addOver', { form: {
      serverJson: JSON.stringify({ proxyType: 1, proxyUpstreamId: upstreamId, listen: '15529', enable: true }),
      serverParamJson: '[]',
      locationJson: '[]',
    } })).json();
    expect(saved.success).toBeTruthy();

    await page.goto('/adminPage/server');
    await page.waitForSelector('table');
    const row = page.locator('tr', { hasText: '15529' });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('e527_stream_up');
    const onclick = await row.locator("button[onclick*=\"del('\"]").getAttribute('onclick');
    serverId = onclick.match(/del\('([^']+)'/)[1];

    // 正確指向 TCP/UDP 負載均衡時照常產生 proxy_pass
    const preview = await (await csrfPost(page, '/adminPage/main/preview', { form: { id: serverId, type: 'server' } })).json();
    expect(JSON.stringify(preview)).toContain('proxy_pass e527_stream_up');

    const refused = await (await csrfPost(page, '/adminPage/upstream/del', { form: { id: upstreamId } })).json();
    expect(refused.success).toBeFalsy();
    expect(refused.msg).toContain('TCP 15529');

    // 頁面上按刪除也看得到同一個提示，資料列仍在（E-561：Vue 頁，確認改走 ant Modal.confirm）
    const messages = await i18n(page);
    await page.goto('/adminPage/upstream');
    await page.locator('#app tr', { hasText: 'e527_stream_up' }).locator('.actions')
      .getByRole('button', { name: spaced(messages['commonStr.del']), exact: true }).click();
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();
    await expect(page.locator('.ant-message')).toContainText('TCP 15529');
    await page.goto('/adminPage/upstream');
    await expect(page.locator('#app tr', { hasText: 'e527_stream_up' })).toHaveCount(1);
  } finally {
    if (serverId) await csrfPost(page, '/adminPage/server/del', { form: { id: serverId } });
    const removed = await (await csrfPost(page, '/adminPage/upstream/del', { form: { id: upstreamId } })).json();
    expect(removed.success).toBeTruthy();
  }
});

test('負載均衡的區塊編輯器類型只有 HTTP 與 TCP/UDP', async ({ page }) => {
  await login(page);
  const messages = await i18n(page);
  await page.goto('/adminPage/upstream');
  await page.locator('#app .spa-toolbar').getByRole('button', { name: spaced(messages['upstreamStr.addBlock']), exact: true }).click();
  await expect(page.locator('#blockHeader')).toBeVisible();

  // E-561：ant Select 沒有原生 option，value 不再可驗；展開下拉後比對選項文字
  const select = page.locator('.ant-select').filter({ has: page.locator('#blockContext') });
  await select.locator('.ant-select-selector').click();
  await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveText(['HTTP', 'TCP/UDP']);
  await expect(select).not.toHaveClass(/ant-select-disabled/);
});
