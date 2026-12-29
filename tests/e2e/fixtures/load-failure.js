const { expect } = require('@playwright/test');

/**
 * 掛在 spa_mount.html／basic/spa.html 的 16 個後台頁、log/tailSpa.html 的即時日誌頁與 crowdsecGuard/index.html 的 CrowdSec 防護頁：
 * [網址, 入口檔名（/js/spa/<入口>.js）, 掛載點]
 */
const PAGES = [
  'admin', 'basic', 'conf', 'export', 'http', 'log', 'monitor', 'operateLog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
].map(entry => [`/adminPage/${entry}`, entry, '#app']);
PAGES.push(['/adminPage/log/tail', 'logTail', '#logTailApp']);
PAGES.push(['/adminPage/crowdsecGuard', 'crowdsecGuard', '#crowdsecGuardApp']);

/** 字典也沒載到時的內建英文 */
const BUILT_IN = { message: 'Failed to load the page.', reload: 'Reload' };
const builtInText = async () => BUILT_IN;

/** 伺服器目前語系的字典文字；用 page.request 取，不受 page.route 攔截影響 */
async function dictionaryText(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const text = { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] };
  expect(text).toEqual({ message: expect.stringMatching(/\S/), reload: expect.stringMatching(/\S/) });
  return text;
}

/**
 * 頁面停在載入失敗畫面：訊息與唯一一顆重新載入鈕。
 * 選擇器限定頁面自己的掛載點：後台外框（#adminShellApp）載入失敗時也會畫 [data-load-failed]。
 */
async function expectLoadFailed(page, { message, reload }, mount = '#app') {
  const block = page.locator(`${mount} [data-load-failed]`);
  await expect(block).toBeVisible();
  await expect(block).toContainText(message);
  await expect(block.locator('button')).toHaveCount(1);
  await expect(block.locator('button')).toHaveText(reload);
}

/**
 * 資料端點讀取失敗：頁面本身已畫出，錯誤是頁內的 Alert（不是入口失敗的 [data-load-failed]），附唯一一顆重新載入鈕。
 */
async function expectReadFailed(page, { message, reload }) {
  const alert = page.locator('#app .ant-alert-error');
  await expect(alert.locator('.ant-alert-message')).toHaveText(message);
  await expect(alert.getByRole('button')).toHaveCount(1);
  // ant-design-vue 會在兩個中文字的按鈕文字中間插空白
  expect((await alert.getByRole('button').innerText()).replace(/\s/g, '')).toBe(reload.replace(/\s/g, ''));
}

/** 開 url，expectFailure 通過後頁面留在原地：網址不變、沒有轉址或自動重新載入、沒有舊頁內容 */
async function expectStays(page, url, expectFailure, legacySelector) {
  const navigations = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
  });
  await page.goto(url);
  await expectFailure();
  // 給自動重新載入或轉址發生的時間：這裡驗的是「沒有發生」，沒有可等的事件
  await page.waitForTimeout(1000);

  await expect(page).toHaveURL(url);
  expect(new URL(page.url()).searchParams.has('legacy'), 'legacy in URL').toBe(false);
  expect(navigations, 'main frame navigations').toHaveLength(1);
  await expect(page.locator(legacySelector)).toHaveCount(0);
}

/**
 * 開 url（攔截要先設好），頁面停在載入失敗畫面。
 * @param {string} legacySelector 只有該頁舊版才有的元素
 */
async function expectStaysOnLoadFailure(page, url, text, legacySelector) {
  await expectStays(page, url, () => expectLoadFailed(page, text), legacySelector);
}

/** 同上，但失敗的是資料端點：頁面停在頁內的讀取失敗訊息 */
async function expectStaysOnReadFailure(page, url, text, legacySelector) {
  await expectStays(page, url, () => expectReadFailed(page, text), legacySelector);
}

/**
 * 讓 page 以為正在管理遠端節點：只改主控 shell/bootstrap 回應的 node.kind，其餘照實。
 * 伺服器仍是本機模式，請求不會轉發；要真的轉發請用 startRemoteStub 的替身節點。
 */
async function asRemoteNode(page) {
  await page.route('**/adminPage/shell/bootstrap', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.obj.node.kind = 'remote';
    await route.fulfill({ response, json: body });
  });
}

module.exports = {
  PAGES, BUILT_IN, builtInText, dictionaryText, expectLoadFailed, expectStaysOnLoadFailure, expectStaysOnReadFailure, asRemoteNode,
};
