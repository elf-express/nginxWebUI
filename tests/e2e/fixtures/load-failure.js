const { expect } = require('@playwright/test');

/** 掛在 spa_mount.html／basic/spa.html 的 16 個後台頁：[網址, 入口檔名（/js/spa/<入口>.js）] */
const PAGES = [
  'admin', 'basic', 'conf', 'export', 'http', 'log', 'monitor', 'operateLog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
].map(entry => [`/adminPage/${entry}`, entry]);

/** 字典也沒載到時的內建英文 */
const BUILT_IN = { message: 'Failed to load the page.', reload: 'Reload' };
const builtInText = async () => BUILT_IN;

/** 伺服器目前語系的字典文字；要攔 /adminPage/i18n 的測試先取好再攔 */
async function dictionaryText(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const text = { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] };
  expect(text).toEqual({ message: expect.stringMatching(/\S/), reload: expect.stringMatching(/\S/) });
  return text;
}

/**
 * 頁面停在載入失敗畫面：訊息與唯一一顆重新載入鈕。
 * 選擇器限定 #app：crowdsecGuardApp、dashboardApp 的掛載點平常就帶 data-load-failed。
 */
async function expectLoadFailed(page, { message, reload }) {
  const block = page.locator('#app [data-load-failed]');
  await expect(block).toBeVisible();
  await expect(block).toContainText(message);
  await expect(block.locator('button')).toHaveCount(1);
  await expect(block.locator('button')).toHaveText(reload);
}

/**
 * 開 url（攔截要先設好），頁面停在載入失敗畫面：網址不變、沒有轉址或自動重新載入、沒有舊頁內容。
 * @param {string} legacySelector 只有該頁舊版才有的元素
 */
async function expectStaysOnLoadFailure(page, url, text, legacySelector) {
  const navigations = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
  });
  await page.goto(url);
  await expectLoadFailed(page, text);
  // 給自動重新載入或轉址發生的時間：這裡驗的是「沒有發生」，沒有可等的事件
  await page.waitForTimeout(1000);

  await expect(page).toHaveURL(url);
  expect(new URL(page.url()).searchParams.has('legacy'), 'legacy in URL').toBe(false);
  expect(navigations, 'main frame navigations').toHaveLength(1);
  await expect(page.locator(legacySelector)).toHaveCount(0);
}

module.exports = { PAGES, BUILT_IN, builtInText, dictionaryText, expectLoadFailed, expectStaysOnLoadFailure };
