/**
 * E-814：Vue 頁的入口程式載不到時留在原頁，由頁面殼的行內程式顯示訊息與重新載入鈕，
 * 不轉去 ?legacy=1、也不自己重新載入。入口沒載到、模組載入與導覽都要真的瀏覽器，單元測試測不到。
 * E-815：遠端節點沒有資料端點（404）時同樣留在原頁，顯示主控字典的「節點版本過舊」。
 * E-902：CrowdSec 防護頁（自己的殼 crowdsecGuard/index.html）也一樣，入口載不到與掛載前失敗都有重新載入鈕。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');
const {
  PAGES, BUILT_IN, dictionaryText, expectLoadFailed, expectStaysOnReadFailure, asRemoteNode,
} = require('./fixtures/load-failure');

const SITE = '/adminPage/siteResource';
const TAIL = ['/adminPage/log/tail', 'logTail', '#logTailApp'];
const GUARD = ['/adminPage/crowdsecGuard', 'crowdsecGuard', '#crowdsecGuardApp'];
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

const MAX_TABS = 30;

/** 從目前的焦點按 Tab，直到 target 取得焦點 */
async function tabTo(page, target) {
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(el => el === document.activeElement)) break;
  }
  await expect(target).toBeFocused();
}

const focusStyle = target => target.evaluate(el => {
  const { outlineStyle, outlineWidth, outlineColor, outlineOffset, boxShadow } = getComputedStyle(el);
  return { focusVisible: el.matches(':focus-visible'), outlineStyle, outlineWidth, outlineColor, outlineOffset, boxShadow };
});

test.describe('Vue page load failure', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('entry failure shows a message on every page', async ({ page }) => {
    test.setTimeout(240000); // 18 頁逐一開，每頁再等 1 秒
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
    for (const [url, entry, mount] of [[SITE, 'siteResource', '#app'], TAIL, GUARD]) {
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
    // 四個殼各有一份：siteResource 走 spa_mount.html，basic 走自己的 basic/spa.html，即時日誌頁走 log/tailSpa.html，
    // CrowdSec 防護頁走 crowdsecGuard/index.html
    for (const [url, entry, mount] of [
      [SITE, 'siteResource', '#app'],
      ['/adminPage/basic', 'basic', '#app'],
      TAIL,
      GUARD,
    ]) {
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

  test('reload button shows a focus outline when reached by keyboard', async ({ page }) => {
    const expectOutline = async (mount) => {
      const button = page.locator(`${mount} [data-load-failed][role="alert"] button`);
      await expect(button).toBeVisible();
      await tabTo(page, button);
      const actual = await focusStyle(button);
      expect(actual.focusVisible, ':focus-visible').toBe(true);
      expect(actual.outlineStyle, 'outline-style').toBe('solid');
      expect(actual.outlineWidth, 'outline-width').toBe('1px');
      expect(actual.outlineColor, 'outline-color').toBe('rgb(198, 97, 63)');
      expect(actual.outlineOffset, 'outline-offset').toBe('2px');
      expect(actual.boxShadow, 'box-shadow').toContain('rgba(198, 97, 63, 0.28)');
    };

    for (const [url, entry, mount] of [
      ['/adminPage/server', 'server', '#app'],
      ['/adminPage/basic', 'basic', '#app'],
      TAIL,
      GUARD,
    ]) {
      await test.step(`entry ${url}`, async () => {
        await page.route(entryGlob(entry), route => route.abort());
        await page.goto(url);
        await expectOutline(mount);
        await page.unroute(entryGlob(entry));
      });
    }

    await test.step('dictionary failure', async () => {
      const i18n = '**/adminPage/i18n*';
      await page.route(i18n, route => route.fulfill({ status: 500 }));
      await page.goto('/adminPage/basic');
      await expectOutline('#app');
      await page.unroute(i18n);
    });
  });

  // 對照：外框只套同時帶 role="alert" 的失敗區塊；只帶 data-load-failed 的區塊，裡面的按鈕不套用
  test('data-load-failed without role gets no focus outline', async ({ page }) => {
    const [url, , mount] = GUARD;
    await page.goto(url);
    await expect(page.locator('h1')).toHaveText(/CrowdSec/);
    await page.locator(mount).evaluate(app => {
      const block = document.createElement('div');
      block.setAttribute('data-load-failed', '');
      const extra = document.createElement('button');
      extra.type = 'button';
      extra.id = 'e902-extra';
      extra.textContent = 'x';
      block.append(extra);
      app.prepend(block);
    });

    const button = page.locator(`${mount} [data-load-failed]:not([role]) #e902-extra`);
    await tabTo(page, button);
    const actual = await focusStyle(button);
    expect(actual.focusVisible, ':focus-visible').toBe(true);
    expect(actual.outlineStyle, 'outline-style').toBe('none');
  });

  test('crowdsecGuard entry failure reload recovers', async ({ page }) => {
    const [path, entry, mount] = GUARD;
    const url = `${path}?x=1`;
    const text = await dictionaryText(page);
    await page.route(entryGlob(entry), route => route.abort());
    await page.goto(url);
    await expectLoadFailed(page, text, mount);
    const failedUrl = page.url();
    expect(new URL(failedUrl).search, 'query string').toBe('?x=1');

    await page.unroute(entryGlob(entry));
    await page.locator(`${mount} [data-load-failed] button`).click();
    // h1 由入口程式畫出：看得到就代表真的重新載入過
    await expect(page.locator('h1')).toHaveText(/CrowdSec/);
    await expect(page.locator(`${mount} [data-load-failed]`)).toHaveCount(0);
    expect(page.url(), 'URL after reload').toBe(failedUrl);
  });

  test('crowdsecGuard mount failure shows the reload screen', async ({ page }) => {
    const [url, , mount] = GUARD;
    const i18n = '**/adminPage/i18n*';
    await page.route(i18n, route => route.fulfill({ status: 500 }));
    await page.goto(url);
    await expectLoadFailed(page, BUILT_IN, mount);
    // 給自動重新載入或轉址發生的時間：這裡驗的是「沒有發生」，沒有可等的事件
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(url);

    await page.unroute(i18n);
    await page.locator(`${mount} [data-load-failed] button`).click();
    await expect(page.locator('h1')).toHaveText(/CrowdSec/);
    await expect(page.locator(`${mount} [data-load-failed]`)).toHaveCount(0);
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
