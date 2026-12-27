/**
 * E-814：Vue 頁的入口程式載不到時留在原頁，由頁面殼的行內函式 spaLoadFailed() 顯示訊息與重新載入鈕，
 * 不轉去 ?legacy=1、也不自己重新載入。入口沒載到、模組載入與導覽都要真的瀏覽器，單元測試測不到。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');
const { PAGES, expectLoadFailed } = require('./fixtures/load-failure');

const BUILT_IN = { message: 'Failed to load the page.', reload: 'Reload' };
const SITE = '/adminPage/siteResource';
const entryGlob = entry => `**/js/spa/${entry}.js*`;

/** 伺服器目前語系的字典文字 */
async function dictionaryText(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const text = { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] };
  expect(text).toEqual({ message: expect.stringMatching(/\S/), reload: expect.stringMatching(/\S/) });
  return text;
}

/** 改寫 path 那一頁的 HTML：common.html 輸出的 spaStr.<key> = "…"; 換成 replacement；同一頁後設的蓋過先設的 */
async function rewriteDictionary(page, path, replacements) {
  await page.route(url => url.pathname === path, async route => {
    const response = await route.fetch();
    let body = await response.text();
    for (const [key, replacement] of Object.entries(replacements)) {
      const line = new RegExp(`^[ \\t]*spaStr\\.${key} = .*$`, 'm');
      expect(body).toMatch(line);
      body = body.replace(line, replacement);
    }
    await route.fulfill({ response, body });
  });
}

test.describe('Vue page load failure', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('entry failure shows a message on every page', async ({ page }) => {
    test.setTimeout(240000); // 16 頁逐一開，每頁再等 1 秒
    const text = await dictionaryText(page);
    const navigations = [];
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
    });

    for (const [url, entry] of PAGES) {
      await test.step(url, async () => {
        let entryRequests = 0;
        await page.route(entryGlob(entry), route => {
          entryRequests += 1;
          return route.abort();
        });
        navigations.length = 0;

        await page.goto(`${url}?x=1`);
        await expect(page).toHaveURL(`${url}?x=1`);
        await expectLoadFailed(page, text);
        // 給自動重新載入或轉址發生的時間：這裡驗的是「沒有發生」，沒有可等的事件
        await page.waitForTimeout(1000);

        await expectLoadFailed(page, text);
        await expect(page).toHaveURL(`${url}?x=1`);
        expect(navigations, 'main frame navigations').toHaveLength(1);
        expect(entryRequests, 'entry requests').toBe(1);
      });
    }
  });

  test('entry failure without dictionary shows built-in English', async ({ page }) => {
    const text = await dictionaryText(page);
    await page.route(entryGlob('siteResource'), route => route.abort());

    await rewriteDictionary(page, SITE, { loadFailed: '', reload: '' });
    await page.goto(SITE);
    await expectLoadFailed(page, BUILT_IN);

    // 只缺一個時，另一個仍用字典
    await rewriteDictionary(page, SITE, { loadFailed: '' });
    await page.goto(SITE);
    await expectLoadFailed(page, { message: BUILT_IN.message, reload: text.reload });
  });

  test('entry failure shows dictionary text literally', async ({ page }) => {
    // 兩個殼各有一份 spaLoadFailed()：siteResource 走 spa_mount.html，basic 走自己的 basic/spa.html
    for (const [url, entry] of [[SITE, 'siteResource'], ['/adminPage/basic', 'basic']]) {
      await test.step(url, async () => {
        await page.route(entryGlob(entry), route => route.abort());
        await rewriteDictionary(page, url, {
          loadFailed: 'spaStr.loadFailed = "<b>x</b>";',
          reload: 'spaStr.reload = "<b>x</b>";',
        });

        await page.goto(url);
        await expectLoadFailed(page, { message: '<b>x</b>', reload: '<b>x</b>' });
        await expect(page.locator('#app [data-load-failed] b'), `${url} <b> elements`).toHaveCount(0);
        // 與 frontend/src/shared/loadFailure.ts 畫的結構相同
        expect(await page.locator('#app').innerHTML(), `${url} #app structure`).toBe(
          '<div data-load-failed="" role="alert"><p>&lt;b&gt;x&lt;/b&gt;</p>'
          + '<button type="button">&lt;b&gt;x&lt;/b&gt;</button></div>',
        );
      });
    }
  });

  test('reload button loads the page again', async ({ page }) => {
    const text = await dictionaryText(page);
    await page.route(entryGlob('siteResource'), route => route.abort());
    await page.goto(SITE);
    await expectLoadFailed(page, text);

    await page.unroute(entryGlob('siteResource'));
    await page.locator('#app [data-load-failed] button').click();
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('#app [data-load-failed]')).toHaveCount(0);

    // 頁面已畫出後才進失敗處理：不蓋掉畫面
    await page.evaluate(() => window.spaLoadFailed());
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('#app [data-load-failed]')).toHaveCount(0);
  });
});
