/**
 * E-814：Vue 頁的入口程式載不到時留在原頁，由頁面殼的行內程式顯示訊息與重新載入鈕，
 * 不轉去 ?legacy=1、也不自己重新載入。入口沒載到、模組載入與導覽都要真的瀏覽器，單元測試測不到。
 * E-815：遠端節點沒有資料端點（404）時同樣留在原頁，顯示主控字典的「節點版本過舊」。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');
const {
  PAGES, BUILT_IN, dictionaryText, expectLoadFailed, expectStaysOnReadFailure, asRemoteNode,
} = require('./fixtures/load-failure');

const SITE = '/adminPage/siteResource';
const TAIL = ['/adminPage/log/tail', 'logTail', '#logTailApp'];
const entryGlob = entry => `**/js/spa/${entry}.js*`;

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
    test.setTimeout(240000); // 17 頁逐一開，每頁再等 1 秒
    const text = await dictionaryText(page);
    const navigations = [];
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
    });

    for (const [url, entry, mount] of PAGES) {
      await test.step(url, async () => {
        let entryRequests = 0;
        await page.route(entryGlob(entry), route => {
          entryRequests += 1;
          return route.abort();
        });
        navigations.length = 0;

        await page.goto(`${url}?x=1`);
        await expect(page).toHaveURL(`${url}?x=1`);
        await expectLoadFailed(page, text, mount);
        // 給自動重新載入或轉址發生的時間：這裡驗的是「沒有發生」，沒有可等的事件
        await page.waitForTimeout(1000);

        await expectLoadFailed(page, text, mount);
        await expect(page).toHaveURL(`${url}?x=1`);
        expect(navigations, 'main frame navigations').toHaveLength(1);
        expect(entryRequests, 'entry requests').toBe(1);
      });
    }
  });

  test('entry failure without dictionary shows built-in English', async ({ page }) => {
    const text = await dictionaryText(page);
    for (const [url, entry, mount] of [[SITE, 'siteResource', '#app'], TAIL]) {
      await test.step(url, async () => {
        await page.route(entryGlob(entry), route => route.abort());

        await rewriteDictionary(page, url, { loadFailed: '', reload: '' });
        await page.goto(url);
        await expectLoadFailed(page, BUILT_IN, mount);

        // 只缺一個時，另一個仍用字典
        await rewriteDictionary(page, url, { loadFailed: '' });
        await page.goto(url);
        await expectLoadFailed(page, { message: BUILT_IN.message, reload: text.reload }, mount);
      });
    }
  });

  test('entry failure shows dictionary text literally', async ({ page }) => {
    // 三個殼各有一份：siteResource 走 spa_mount.html，basic 走自己的 basic/spa.html，即時日誌頁走 log/tailSpa.html
    for (const [url, entry, mount] of [[SITE, 'siteResource', '#app'], ['/adminPage/basic', 'basic', '#app'], TAIL]) {
      await test.step(url, async () => {
        await page.route(entryGlob(entry), route => route.abort());
        await rewriteDictionary(page, url, {
          loadFailed: 'spaStr.loadFailed = "<b>x</b>";',
          reload: 'spaStr.reload = "<b>x</b>";',
        });

        await page.goto(url);
        await expectLoadFailed(page, { message: '<b>x</b>', reload: '<b>x</b>' }, mount);
        await expect(page.locator(`${mount} [data-load-failed] b`), `${url} <b> elements`).toHaveCount(0);
        // 與 frontend/src/shared/loadFailure.ts 畫的結構相同
        expect(await page.locator(mount).innerHTML(), `${url} ${mount} structure`).toBe(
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

  // 遠端模式由攔截造出（asRemoteNode）；經替身節點真的轉發的是 79 的 remote node without pageData shows node outdated
  test('remote node 404 shows node outdated', async ({ page }) => {
    const { messages } = (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj;
    expect(messages['shellStr.nodeOutdated']).toMatch(/\S/);
    const text = { message: messages['shellStr.nodeOutdated'], reload: (await dictionaryText(page)).reload };
    await asRemoteNode(page);

    for (const [endpoint, url, legacySelector] of [
      ['conf/pageData', '/adminPage/conf', '#cmdForm'],
      ['monitor/pageData', '/adminPage/monitor', '#netDiv'],
      ['http/pageData', '/adminPage/http', '.layui-collapse'],
      ['protectionCert/pageData', '/adminPage/protectionCert', '.layui-tab'],
      ['protectionCert/certPage', '/adminPage/protectionCert#cert', '.layui-tab'],
    ]) {
      await test.step(endpoint, async () => {
        let requests = 0;
        const pattern = `**/adminPage/${endpoint}*`;
        await page.route(pattern, route => {
          requests += 1;
          return route.fulfill({ status: 404 });
        });
        await page.goto('about:blank'); // 與前一輪只差 # 的網址不會重新載入頁面
        await expectStaysOnReadFailure(page, url, text, legacySelector);
        expect(requests, `${endpoint} requests`).toBe(1);
        await page.unroute(pattern);
      });
    }
  });
});
