/**
 * E-485：首頁全站 QPS 區塊（Vue）。E2E 的獨立 server 沒有 nginx，真實後端只會回 unavailable；
 * 有數值、動作失敗與遠端節點的畫面以 page.route 攔截 /adminPage/dashboard/qps* 模擬，攔截只作用在該測試的 page。
 * 文案一律從目前語系的 messages*.properties 讀出比對。打真實後端改過監控狀態的測試，結束時按重試還原成 pending 類狀態。
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { PROJECT_ROOT, login, csrfPost } = require('./helpers');

const QPS = '/adminPage/dashboard/qps';
const RETRY = '/adminPage/dashboard/qpsRetry';
const DISABLE = '/adminPage/dashboard/qpsDisable';
const SNAPSHOT = '/adminPage/dashboard/snapshot';
// 沒有 nginx 時 pending 狀態可能的原因：排程還沒做過預檢是 pendingChanges，做過之後是 nginxNotRunning
const PENDING_REASONS = ['pendingChanges', 'nginxNotRunning'];
const DASH = '—';
const CDN = /esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/;
const NOT_LOCAL = /^https?:\/\/(?!localhost:18080(?:\/|$)|127\.0\.0\.1:18080(?:\/|$))/;
const MESSAGE_FILES = { zh: 'messages.properties', zh_TW: 'messages_zh_TW.properties', en_US: 'messages_en_US.properties' };

/** 讀 ISO-8859-1 的 properties 檔，處理續行、註解與 \uXXXX 等跳脫 */
function parseProperties(file) {
  const lines = fs.readFileSync(file, 'latin1').split(/\r?\n/);
  const result = {};
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^[ \t\f]+/, '');
    if (line === '' || line[0] === '#' || line[0] === '!') continue;
    // 行尾奇數個反斜線表示續行
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) {
      line = line.slice(0, -1) + lines[++i].replace(/^[ \t\f]+/, '');
    }
    let k = 0;
    while (k < line.length && !'=: \t\f'.includes(line[k])) k += line[k] === '\\' ? 2 : 1;
    const key = unescapeProperty(line.slice(0, k));
    let rest = line.slice(k).replace(/^[ \t\f]*/, '');
    if (rest[0] === '=' || rest[0] === ':') rest = rest.slice(1).replace(/^[ \t\f]*/, '');
    result[key] = unescapeProperty(rest);
  }
  return result;
}

function unescapeProperty(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (whole, esc) => {
    if (esc[0] === 'u' && esc.length === 5) return String.fromCharCode(parseInt(esc.slice(1), 16));
    return { t: '\t', n: '\n', r: '\r', f: '\f' }[esc] ?? esc;
  });
}

/** 目前語系（以前端字典端點為準）與對應 properties 檔的字串 */
async function loadMessages(page) {
  const res = await page.request.get('/adminPage/i18n');
  const body = await res.json();
  const lang = body.obj.lang;
  expect(Object.keys(MESSAGE_FILES)).toContain(lang);
  const all = parseProperties(path.join(PROJECT_ROOT, 'src/main/resources', MESSAGE_FILES[lang]));
  const msg = (key, ...args) => {
    const template = all[key];
    expect(template, `${MESSAGE_FILES[lang]} 缺少 ${key}`).toBeTruthy();
    return template.replace(/\{(\d+)\}/g, (whole, index) => (args[Number(index)] === undefined ? whole : String(args[Number(index)])));
  };
  return { lang, msg };
}

/** antd 會在兩個 CJK 字之間插空白，比對按鈕文字前先去掉空白 */
const squash = (text) => (text ?? '').replace(/\s+/g, '');

/** 同上，給 getByRole 的 name 用：每個字之間允許空白 */
const spaced = (text) => new RegExp(`^\\s*${[...squash(text)].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')}\\s*$`);

const isPath = (url, pathname) => new URL(url).pathname === pathname;

function complete({ rate = 1234.5, windowSeconds = 59.5, series } = {}) {
  const now = Date.now();
  return {
    status: 'complete',
    reason: '',
    observedFrom: now - 60_000,
    observedTo: now,
    data: {
      scope: 'instance',
      includesMonitorRequests: true,
      windowSeconds,
      rate,
      series: series ?? [
        { at: now - 30_000, rate: 6 },
        { at: now - 25_000, rate: 7.5 },
        { at: now - 20_000 },
        { at: now - 15_000, rate: 9 },
        { at: now - 10_000, rate: 10 },
        { at: now - 5_000, rate: 8 },
        { at: now, rate: 8.25 },
      ],
    },
  };
}
const unavailable = (reason) => ({ status: 'unavailable', reason });
const json = (obj) => ({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });

/** 攔截 GET qps；測試中改 state.current，下一次輪詢就回新值 */
async function mockQps(page, initial) {
  const state = { current: initial, gets: 0 };
  await page.route((url) => url.pathname === QPS, (route) => {
    state.gets++;
    return route.fulfill(json(state.current));
  });
  return state;
}

async function openDashboard(page) {
  await page.goto('/adminPage/monitor?legacy=1');
  // 測試 server 沒有 nginx，monitor 頁會先彈出安裝方式視窗，遮罩會擋住點擊
  await page.evaluate(() => window.layer?.closeAll());
  const panel = page.getByTestId('qps-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('qps-loading')).toHaveCount(0);
  return panel;
}

/**
 * 等下一次輪詢的回應被畫面處理完：輪詢是固定間隔，再下一次請求送出時，前一次的回應一定已經套用
 */
async function nextPollHandled(page) {
  const isGet = (req) => isPath(req.url(), QPS) && req.method() === 'GET';
  await page.waitForResponse((res) => isGet(res.request()));
  await page.waitForRequest(isGet);
}

async function csrfCookie(page) {
  const cookie = (await page.context().cookies()).find((c) => c.name === 'NWUI_CSRF');
  expect(cookie).toBeTruthy();
  return cookie.value;
}

/** 區塊內不應出現未翻譯的鍵或 NaN／undefined */
async function expectNoRawText(panel) {
  const text = await panel.innerText();
  expect(text).not.toMatch(/NaN|undefined|dashboardStr\./);
}

test.describe('首頁 QPS 區塊（E-485）', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('真實後端：不可用時大字是 —，原因與範圍是目前語系的文案', async ({ page }) => {
    const { msg } = await loadMessages(page);
    let lastReason = null;
    page.on('response', async (res) => {
      if (isPath(res.url(), QPS) && res.request().method() === 'GET') {
        try {
          lastReason = (await res.json()).obj.reason;
        } catch {
          // 被前端中止的請求沒有本文，略過
        }
      }
    });
    const panel = await openDashboard(page);
    const reason = panel.getByTestId('qps-reason');
    await expect(reason).toBeVisible();
    // 文案對應頁面最近一次取得的原因；排程可能在途中把 pendingChanges 換成 nginxNotRunning
    await expect.poll(async () => {
      const text = await reason.textContent();
      if (!PENDING_REASONS.includes(lastReason)) return `unexpected reason ${lastReason}`;
      const expected = msg(`dashboardStr.qpsReason_${lastReason}`);
      return text === expected ? 'match' : `${text} != ${expected}`;
    }).toBe('match');
    await expect(panel.getByTestId('qps-value')).toHaveText(DASH);
    await expect(panel.getByTestId('qps-value')).not.toHaveText(/\d/);
    await expect(panel.getByTestId('qps-scope')).toHaveText(msg('dashboardStr.qpsScope'));
    await expect(panel.getByTestId('qps-note')).toHaveCount(0);
    await expect(panel.getByTestId('qps-no-trend')).toHaveText(msg('dashboardStr.noData'));
    await expectNoRawText(panel);
  });

  test('切換站台篩選：QPS 區塊不重新掛載、不變成載入中、不多打 GET qps', async ({ page }) => {
    const serverName = `e485-ui-${randomUUID().slice(0, 8)}.e2e.test`;
    const serverJson = JSON.stringify({ proxyType: 0, serverName, listen: '18993', enable: true, def: 0 });
    const added = await (await csrfPost(page, '/adminPage/server/addOver', { form: { serverJson, serverParamJson: '[]', locationJson: '[]' } })).json();
    expect(added.success, JSON.stringify(added)).toBe(true);
    const servers = (await (await page.request.get('/adminPage/dashboard/servers')).json()).obj;
    const created = servers.find((s) => s.name === serverName);
    expect(created, JSON.stringify(servers)).toBeTruthy();
    try {
      await mockQps(page, complete());
      const panel = await openDashboard(page);
      const value = panel.getByTestId('qps-value');
      const note = panel.getByTestId('qps-note');
      await expect(value).toHaveText('1,234.50');
      const noteText = await note.textContent();
      await expect(panel.getByTestId('qps-trend').locator('canvas').first()).toBeVisible();

      // 標記目前的節點並監看切換期間的變化：出現載入中或大字改變都記下來
      await panel.evaluate((el) => {
        el.__e485Marker = true;
        window.__e485Canvas = el.querySelector('[data-testid="qps-trend"] canvas');
        window.__e485Changes = [];
        const original = el.querySelector('[data-testid="qps-value"]').textContent;
        new MutationObserver(() => {
          if (el.querySelector('[data-testid="qps-loading"]')) window.__e485Changes.push('loading');
          const now = el.querySelector('[data-testid="qps-value"]')?.textContent;
          if (now !== original) window.__e485Changes.push(`value:${now}`);
        }).observe(el, { subtree: true, childList: true, characterData: true });
      });

      // 剛輪詢完才切換：切換若觸發 GET qps，會在下一次 5 秒輪詢之前送出
      const qpsGets = [];
      page.on('request', (req) => {
        if (isPath(req.url(), QPS) && req.method() === 'GET') qpsGets.push(Date.now());
      });
      await page.waitForResponse((res) => isPath(res.url(), QPS));
      const polledAt = Date.now();
      const snapshot = page.waitForResponse((res) => isPath(res.url(), SNAPSHOT) && new URL(res.url()).searchParams.get('serverId') === created.id);
      await page.locator('.dash-site').click();
      await page.locator('.ant-select-item-option').filter({ hasText: serverName }).click();
      await snapshot;
      await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(serverName);
      // 等到下一次輪詢送出：此時新篩選的 snapshot 回應早已套用到畫面
      await page.waitForRequest((req) => isPath(req.url(), QPS) && req.method() === 'GET');
      await expect(page.locator('.dash-updated')).toBeVisible();

      const sincePoll = qpsGets.filter((at) => at > polledAt).map((at) => at - polledAt);
      expect(sincePoll, '切換後只應有下一次定時輪詢').toHaveLength(1);
      expect(sincePoll[0]).toBeGreaterThan(4000);
      expect(await panel.evaluate((el) => el.__e485Marker === true)).toBe(true);
      expect(await panel.evaluate((el) => el.querySelector('[data-testid="qps-trend"] canvas') === window.__e485Canvas)).toBe(true);
      expect(await page.evaluate(() => window.__e485Changes)).toEqual([]);
      await expect(panel.getByTestId('qps-loading')).toHaveCount(0);
      await expect(value).toHaveText('1,234.50');
      await expect(note).toHaveText(noteText);
    } finally {
      await csrfPost(page, '/adminPage/server/del', { form: { id: created.id } });
    }
  });

  test('真實後端停用：取消不送出，確認後顯示已停用與重試，按重試回到 pending 類原因', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const disablePosts = [];
    page.on('request', (req) => {
      if (isPath(req.url(), DISABLE)) disablePosts.push(req);
    });
    try {
      // 先讓原因固定成 pending 類，停用按鈕才會出現
      expect((await (await csrfPost(page, RETRY)).json()).obj.reason).toBe('nginxNotRunning');
      const panel = await openDashboard(page);
      const reason = panel.getByTestId('qps-reason');
      const retry = panel.getByTestId('qps-retry');
      const disable = panel.getByTestId('qps-disable');
      await expect(reason).toHaveText(msg('dashboardStr.qpsReason_nginxNotRunning'));
      await expect(retry).toHaveCount(0);
      await expect(disable).toBeVisible();

      await disable.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText(msg('dashboardStr.qpsDisableConfirm'));
      await dialog.getByRole('button', { name: spaced(msg('commonStr.close')) }).click();
      await expect(dialog).toHaveCount(0);
      expect(disablePosts).toHaveLength(0);
      await expect(reason).toHaveText(msg('dashboardStr.qpsReason_nginxNotRunning'));

      await disable.click();
      const disabled = page.waitForResponse((res) => isPath(res.url(), DISABLE));
      await page.getByRole('dialog').getByRole('button', { name: spaced(msg('dashboardStr.qpsDisable')) }).click();
      expect((await (await disabled).json()).obj).toEqual(unavailable('disabled'));
      expect(disablePosts).toHaveLength(1);
      expect(disablePosts[0].method()).toBe('POST');
      expect((await disablePosts[0].allHeaders())['x-csrf-token']).toBe(await csrfCookie(page));
      await expect(reason).toHaveText(msg('dashboardStr.qpsReason_disabled'));
      await expect(panel.getByTestId('qps-value')).toHaveText(DASH);
      await expect(retry).toBeVisible();
      await expect(disable).toHaveCount(0);

      const retried = page.waitForResponse((res) => isPath(res.url(), RETRY));
      await retry.click();
      const after = (await (await retried).json()).obj;
      expect(PENDING_REASONS).toContain(after.reason);
      await expect(reason).toHaveText(msg(`dashboardStr.qpsReason_${after.reason}`));
      await expect(retry).toHaveCount(0);
      await expect(disable).toBeVisible();
      await expectNoRawText(panel);
    } finally {
      await csrfPost(page, RETRY);
    }
  });

  test('有數值：千分位兩位小數、說明含實際視窗秒數、曲線可見，只有停用按鈕', async ({ page }) => {
    const { msg } = await loadMessages(page);
    await mockQps(page, complete({ rate: 1234.5, windowSeconds: 59.5 }));
    const panel = await openDashboard(page);
    await expect(panel.getByTestId('qps-value')).toHaveText('1,234.50');
    await expect(panel.getByTestId('qps-note')).toHaveText(msg('dashboardStr.qpsNote', '59.5'));
    await expect(panel.getByTestId('qps-scope')).toHaveText(msg('dashboardStr.qpsScope'));
    await expect(panel.getByTestId('qps-reason')).toHaveCount(0);
    await expect(panel.getByTestId('qps-no-trend')).toHaveCount(0);
    const trend = panel.getByTestId('qps-trend');
    await expect(trend).toBeVisible();
    await expect(trend).toHaveAttribute('role', 'img');
    await expect(trend).toHaveAttribute('aria-label', /8\.25/);
    await expect(trend.locator('canvas').first()).toBeVisible();
    await expect(panel.getByTestId('qps-retry')).toHaveCount(0);
    await expect(panel.getByTestId('qps-disable')).toBeVisible();
    await expectNoRawText(panel);
  });

  test('每 5 秒輪詢 GET qps', async ({ page }) => {
    const state = await mockQps(page, complete());
    await openDashboard(page);
    await expect.poll(() => state.gets).toBeGreaterThanOrEqual(1);
    const start = state.gets;
    await expect.poll(() => state.gets, { timeout: 12_000 }).toBeGreaterThanOrEqual(start + 2);
  });

  test('重試：進行中再點不重送，POST 帶 CSRF token，完成後顯示數值', async ({ page }) => {
    const state = await mockQps(page, unavailable('applyFailed'));
    const posts = [];
    await page.route((url) => url.pathname === RETRY, async (route) => {
      posts.push(route.request());
      await new Promise((resolve) => setTimeout(resolve, 1000));
      state.current = complete();
      await route.fulfill(json(complete()));
    });
    const { msg } = await loadMessages(page);
    const panel = await openDashboard(page);
    await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));

    const retry = panel.getByTestId('qps-retry');
    await retry.click();
    await expect(retry).toHaveClass(/ant-btn-loading/);
    // 直接對按鈕派送 click，不受 loading 狀態的游標樣式影響
    await retry.dispatchEvent('click');

    await expect(panel.getByTestId('qps-value')).toHaveText('1,234.50');
    await expect(retry).toHaveCount(0);
    expect(posts).toHaveLength(1);
    expect(posts[0].method()).toBe('POST');
    expect((await posts[0].allHeaders())['x-csrf-token']).toBe(await csrfCookie(page));
  });

  test('重試失敗：顯示失敗提示，原因不變時保留，變為可用後消失', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockQps(page, unavailable('applyFailed'));
    await page.route((url) => url.pathname === RETRY, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    const panel = await openDashboard(page);
    const error = panel.getByTestId('qps-action-error');
    await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));
    await expect(error).toHaveCount(0);

    await panel.getByTestId('qps-retry').click();
    await expect(error).toHaveText(msg('dashboardStr.qpsActionFailed'));
    await expect(error).toHaveAttribute('role', 'alert');

    // 下一次輪詢原因仍是 applyFailed，提示保留
    await nextPollHandled(page);
    await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));
    await expect(error).toBeVisible();

    state.current = complete();
    await expect(panel.getByTestId('qps-value')).toHaveText('1,234.50', { timeout: 12_000 });
    await expect(error).toHaveCount(0);
  });

  test('停用失敗：顯示失敗提示，仍可用時保留，原因改變後消失', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockQps(page, complete());
    await page.route((url) => url.pathname === DISABLE, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    const panel = await openDashboard(page);
    const error = panel.getByTestId('qps-action-error');
    await expect(panel.getByTestId('qps-value')).toHaveText('1,234.50');

    await panel.getByTestId('qps-disable').click();
    await page.getByRole('dialog').getByRole('button', { name: spaced(msg('dashboardStr.qpsDisable')) }).click();
    await expect(error).toHaveText(msg('dashboardStr.qpsActionFailed'));
    await expect(panel.getByTestId('qps-value')).toHaveText('1,234.50');

    await nextPollHandled(page);
    await expect(error).toBeVisible();

    state.current = unavailable('nginxNotRunning');
    await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_nginxNotRunning'), { timeout: 12_000 });
    await expect(error).toHaveCount(0);
  });

  test('看遠端節點：顯示對應文案，不提供重試與停用', async ({ page }) => {
    const { msg } = await loadMessages(page);
    await mockQps(page, unavailable('remoteNode'));
    const panel = await openDashboard(page);
    await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_remoteNode'));
    await expect(panel.getByTestId('qps-value')).toHaveText(DASH);
    await expect(panel.getByTestId('qps-retry')).toHaveCount(0);
    await expect(panel.getByTestId('qps-disable')).toHaveCount(0);
    await expect(panel.locator('button')).toHaveCount(0);
  });

  test('A11y 與離線：動作是有文字的 button，沒有 javascript: 連結，載入首頁不打外部網域', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const external = [];
    page.on('request', (req) => {
      if (NOT_LOCAL.test(req.url()) || CDN.test(req.url())) external.push(req.url());
    });
    await mockQps(page, unavailable('applyFailed'));
    const snapshot = page.waitForResponse((res) => isPath(res.url(), SNAPSHOT));
    const panel = await openDashboard(page);
    await snapshot;
    await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));

    const buttons = panel.locator('button');
    await expect(buttons).toHaveCount(2);
    const labels = [];
    for (const button of await buttons.all()) {
      await expect(button).toHaveAttribute('type', 'button');
      const text = squash(await button.innerText());
      const aria = await button.getAttribute('aria-label');
      expect(text || aria, '按鈕需要可見文字或 aria-label').toBeTruthy();
      labels.push(text);
    }
    expect(labels.sort()).toEqual([squash(msg('dashboardStr.qpsRetry')), squash(msg('dashboardStr.qpsDisable'))].sort());
    await expect(panel.getByRole('button', { name: spaced(msg('dashboardStr.qpsRetry')) })).toBeVisible();
    await expect(panel.getByRole('button', { name: spaced(msg('dashboardStr.qpsDisable')) })).toBeVisible();
    await expect(panel.locator('h2')).toHaveCount(1);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText(msg('dashboardStr.qps'));
    await expect(panel.locator('a[href^="javascript:"]')).toHaveCount(0);
    expect(external, `不應請求外部網域：${external.join(', ')}`).toEqual([]);
  });
});

test.describe('首頁 QPS 曲線跟隨容器寬度（E-728）', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('about:blank');
  });

  async function initialShell(page, rightCollapsed) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((collapsed) => {
      try {
        localStorage.setItem('nwu.shell.leftCollapsed', 'false');
        localStorage.setItem('nwu.shell.rightCollapsed', String(collapsed));
      } catch { /* about:blank */ }
      window.shellResizes = 0;
      window.addEventListener('resize', () => window.shellResizes++);
    }, rightCollapsed);
  }

  async function shellReady(page, left, right) {
    await page.waitForFunction(([l, r]) => document.body?.dataset.adminShell === 'active'
      && document.body.style.getPropertyValue('--admin-shell-left') === l
      && document.body.style.getPropertyValue('--admin-shell-right') === r, [left, right]);
  }

  function measure(page, id) {
    return page.getByTestId(id).evaluate(el => {
      const rects = Array.from(el.querySelectorAll('canvas'), c => c.getBoundingClientRect());
      const canvas = rects.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      return {
        width: el.clientWidth, canvasWidth: canvas?.width,
        fits: el.clientWidth > 0 && !!canvas && Math.abs(canvas.width - el.clientWidth) <= 1
          && Math.abs(canvas.height - el.clientHeight) <= 1 && canvas.right <= el.getBoundingClientRect().right + 1,
      };
    });
  }

  async function fitted(page, id) {
    await expect.poll(() => measure(page, id), { message: id + ' 畫布貼合容器' }).toMatchObject({ fits: true });
    return (await measure(page, id)).width;
  }

  async function noOverflow(page, info) {
    const overflow = await page.evaluate(() => {
      if (!document.getElementById('dashboardApp')) throw new Error('Cannot measure overflow: #dashboardApp is missing');
      const diff = el => el ? el.scrollWidth - el.clientWidth : 0;
      return {
        page: diff(document.documentElement), body: diff(document.body),
        layuiBody: diff(document.querySelector('.layui-body')), dashboard: diff(document.getElementById('dashboardApp')),
      };
    });
    console.log(info.title, overflow);
    info.annotations.push({ type: 'overflow', description: JSON.stringify(overflow) });
    expect(overflow.dashboard).toBe(0);
  }

  async function toggle(page, key) {
    const { msg } = await loadMessages(page);
    await expect.poll(async () => {
      await page.evaluate(() => window.layer?.closeAll());
      return page.locator('.layui-layer-shade').count();
    }).toBe(0);
    await page.locator('#adminShellApp header').getByRole('button', { name: msg(key), exact: true }).click();
  }

  async function capture(page, info, name) {
    await info.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  }

  // R5
  test('qps curve follows the container when the AI panel opens', async ({ page }, info) => {
    await initialShell(page, true);
    let gets = 0;
    await page.route(url => url.pathname === QPS, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      if (++gets > 1) return;
      await shellReady(page, '200px', '0px');
      await route.fulfill(json(complete()));
    });
    await openDashboard(page);
    const before = await fitted(page, 'qps-trend');
    await page.evaluate(() => { window.shellResizes = 0; });
    await toggle(page, 'shellStr.toggleRight');
    await shellReady(page, '200px', '300px');
    await expect.poll(async () => (await measure(page, 'qps-trend')).width).toBeLessThan(before);
    await fitted(page, 'qps-trend');
    await noOverflow(page, info);
    expect(await page.evaluate(() => window.shellResizes)).toBe(0);
    await capture(page, info, 'R5-1');
  });
});
