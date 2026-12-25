// E-633：舊版（?legacy=1）頁面把資料庫、檔案或模板名稱當成文字顯示，不當成 HTML 執行。
// 後端指令輸出的跳脫與診斷卡片由 JUnit／Vitest 與下方 fake nginx 區塊負責；本檔先處理舊頁模板與 JS。
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');

const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 記下 setting 表裡指定鍵的原列（沒有就記 null），供 restoreSettings 還原。 */
function snapshotSettings(keys) {
  return withDb((db) => keys.map((key) => ({
    key,
    row: db.prepare('SELECT id, key, value FROM setting WHERE key = ?').get(key) || null,
  })));
}

function restoreSettings(snapshot) {
  withDb((db) => {
    for (const { key, row } of snapshot) {
      if (!row) {
        db.prepare('DELETE FROM setting WHERE key = ?').run(key);
      } else if (db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(row.value, row.id).changes === 0) {
        const now = String(Date.now());
        db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run(row.id, row.key, row.value, now, now);
      }
    }
  });
}

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

/** 收集頁面未捕捉的例外；呼叫後回傳的陣列會隨頁面執行累積。 */
function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}

/**
 * 執行 body，不論成敗都逐一執行 steps（各自 catch）。
 * body 失敗：丟 body 的錯誤，清理錯誤以 console.error 逐一輸出；
 * body 成功但清理失敗：丟 AggregateError，訊息含每個清理錯誤。
 * 清理需要 body 中才知道的資料時，用閉包變數。
 */
async function withCleanup(body, steps) {
  let bodyError;
  let bodyFailed = false;
  try {
    await body();
  } catch (e) {
    bodyError = e;
    bodyFailed = true;
  }
  const errors = [];
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      errors.push(e);
    }
  }
  const text = (e) => (e && e.message) || String(e);
  if (bodyFailed) {
    errors.forEach((e) => console.error('[cleanup failed after test error] ' + text(e)));
    throw bodyError;
  }
  if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map(text).join(' | '));
}

/** 對每個項目都執行 fn，不因前一筆失敗而略過其餘；全部跑完後有失敗就丟 AggregateError。 */
async function eachAll(items, fn) {
  const errors = [];
  for (const item of items) {
    try {
      await fn(item);
    } catch (e) {
      errors.push(e);
    }
  }
  if (errors.length) throw new AggregateError(errors, errors.map((e) => (e && e.message) || String(e)).join(' | '));
}

async function apiOk(response) {
  const body = await response.json();
  expect(body.success, body.msg).toBe(true);
  return body.obj;
}

const HTTP_IDS = ['e633x1', 'e633q1', 'e633q2', 'e633n1', 'e633n2', 'e633nul'];
const BAK_ID = 'e633bak';
const X = { name: '<img src=x onerror=window.__x=1>', value: '</td><script>window.__y=1</script>', group: '"><b id=g1>' };
const BAK_TIME = '<i id=t1>x</i>';

function cleanupSeed() {
  withDb((db) => {
    db.prepare(`DELETE FROM http WHERE id IN (${HTTP_IDS.map(() => '?').join(',')})`).run(...HTTP_IDS);
    db.prepare('DELETE FROM bak WHERE id = ?').run(BAK_ID);
  });
}

function seed() {
  cleanupSeed();
  withDb((db) => {
    const now = String(Date.now());
    const insert = db.prepare('INSERT INTO http(id,name,value,seq,group_name,enable,config_mode,create_time,update_time)'
      + " VALUES(?,?,?,?,?,'1','legacy',?,?)");
    const rows = [
      ['e633x1', X.name, X.value, X.group],
      ['e633q1', 'e633-q1', 'v1', "it's"],
      ['e633q2', 'e633-q2', 'v2', "it's"],
      ['e633n1', 'e633-n1', 'v3', '633'],
      ['e633n2', 'e633-n2', 'v4', '633'],
      ['e633nul', 'e633-nul', null, '633'],
    ];
    rows.forEach(([id, name, value, group], i) => insert.run(id, name, value, String(900000 + i), group, now, now));
    db.prepare('INSERT INTO bak(id,time,content,create_time,update_time) VALUES(?,?,?,?,?)').run(BAK_ID, BAK_TIME, '# e633', now, now);
  });
}

const rowOf = (page, id) => page.locator('tr').filter({ has: page.locator(`input[name="ids"][value="${id}"]`) });
const checkedOf = (page, id) => page.evaluate((v) => document.querySelector(`input[name="ids"][value="${v}"]`).checked, id);
const globals = (page, names) => page.evaluate((list) => list.map((n) => typeof window[n]), names);

async function selectGroup(page, group) {
  await page.locator(`input[lay-filter="checkGroup"][data-group="${group}"] + .layui-form-checkbox`).click();
}

test.describe('legacy pages render data as text', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(() => seed());
  test.afterAll(() => cleanupSeed());

  test('legacy http page shows injected data as text', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/http?legacy=1');
    const row = rowOf(page, 'e633x1');
    await expect(row.locator('td').nth(1)).toHaveText(X.name);
    await expect(row.locator('td').nth(2)).toHaveText(X.value);
    await expect(page.locator('.layui-colla-title').filter({ hasText: X.group })).toHaveCount(1);
    await expect(page.locator('#g1')).toHaveCount(0);
    expect(await page.locator('input[name="ids"][value="e633x1"]').getAttribute('data-group')).toBe(X.group);
    expect(await page.locator('input[name="httpParamItem"][value="e633x1"]').getAttribute('data-group')).toBe(X.group);
    await page.waitForTimeout(500);
    expect(await globals(page, ['__x', '__y'])).toEqual(['undefined', 'undefined']);
  });

  test('null value row still renders', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/http?legacy=1');
    const row = rowOf(page, 'e633nul');
    await expect(row).toHaveCount(1);
    await expect(row.locator('td').nth(2)).toHaveText('');
  });

  test('group select-all works for a quoted group name', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/http?legacy=1');
    await expect(rowOf(page, 'e633q1')).toHaveCount(1);
    await selectGroup(page, "it's");
    await expect.poll(() => checkedOf(page, 'e633q1')).toBe(true);
    expect(await checkedOf(page, 'e633q2')).toBe(true);
    for (const id of ['e633x1', 'e633n1', 'e633n2', 'e633nul']) expect(await checkedOf(page, id)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('numeric group name still selects its rows', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/http?legacy=1');
    await expect(rowOf(page, 'e633n1')).toHaveCount(1);
    await selectGroup(page, '633');
    await expect.poll(() => checkedOf(page, 'e633n1')).toBe(true);
    for (const id of ['e633n2', 'e633nul']) expect(await checkedOf(page, id)).toBe(true);
    for (const id of ['e633x1', 'e633q1', 'e633q2']) expect(await checkedOf(page, id)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('legacy bak page shows time as text', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/bak');
    await expect(page.locator('td').filter({ hasText: /^<i id=t1>x<\/i>$/ })).toHaveCount(1);
    await expect(page.locator('#t1')).toHaveCount(0);
  });

  test('legacy conf page shows intercepted sub files as text', async ({ page }) => {
    const files = [
      { name: '<i id=n1>.conf', conf: '</textarea><img src=x onerror=window.__x=1>' },
      { name: "a');window.__q=1;('.conf", conf: 'x' },
    ];
    const body = JSON.stringify({ success: true, obj: { conf: '# main', fileList: files } });
    for (const route of ['loadConf', 'loadOrg']) {
      await page.route(`**/adminPage/conf/${route}`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body }));
    }
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/conf?legacy=1');

    const sides = ['#nginxContentOther', '#orgOther'];
    const expectedTitles = files.map((f) => f.name + ' ▼');
    for (const side of sides) {
      await expect(page.locator(`${side} .title`)).toHaveText(expectedTitles);
      const areas = page.locator(`${side} textarea.sub`);
      await expect(areas).toHaveCount(2);
      await expect(areas.nth(0)).toHaveValue(files[0].conf);
      await expect(areas.nth(1)).toHaveValue(files[1].conf);
    }
    expect(await page.locator('#nginxContentOther input[name="subName"]').evaluateAll((els) => els.map((e) => e.value)))
      .toEqual(files.map((f) => f.name));
    await expect(page.locator('#n1')).toHaveCount(0);
    await page.waitForTimeout(500);

    // 開頁就看得到，不用先點任何東西
    for (const side of sides) {
      for (let i = 0; i < 2; i++) {
        await expect(page.locator(`${side} .title`).nth(i)).toBeVisible();
        await expect(page.locator(`${side} textarea.sub`).nth(i)).toBeVisible();
      }
    }

    // 點標題只收合、展開那一個子檔
    for (const side of sides) {
      const titles = page.locator(`${side} .title`);
      const areas = page.locator(`${side} textarea.sub`);
      await titles.nth(1).click();
      await expect(areas.nth(1)).toBeHidden();
      await expect(titles.nth(0)).toBeVisible();
      await expect(titles.nth(1)).toBeVisible();
      await expect(areas.nth(0)).toBeVisible();
      await expect(page.locator(side)).toBeVisible();
      await titles.nth(1).click();
      await expect(areas.nth(1)).toBeVisible();
      await expect(areas.nth(1)).toHaveValue('x');
    }
    expect(await globals(page, ['__x', '__q'])).toEqual(['undefined', 'undefined']);
    expect(errors).toEqual([]);
  });

  test('legacy conf page still shows generated sub files after replace', async ({ page }) => {
    await login(page);
    const dir = path.join(TEST_DATA_DIR, 'e633');
    const confPath = `${dir}/nginx.conf`;
    const settings = snapshotSettings(['nginxPath', 'decompose']);
    const before = withDb((db) => ({
      bak: db.prepare('SELECT id FROM bak').all().map((r) => r.id),
      sub: db.prepare('SELECT id FROM bak_sub').all().map((r) => r.id),
    }));
    const serverName = 'e633-split.test';
    await withCleanup(async () => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(confPath, '# e633 main\n');
      await apiOk(await csrfPost(page, '/adminPage/server/addOver', {
        form: { serverJson: JSON.stringify({ listen: '16331', serverName, proxyType: 0 }), locationJson: '[]', serverParamJson: '[]' },
      }));
      const list = await apiOk(await page.request.get('/adminPage/server/pageData?keywords=' + serverName));
      const created = list.records.find((r) => r.serverName === serverName && r.listen === '16331');
      expect(created).toBeDefined();
      const saved = await apiOk(await csrfPost(page, '/adminPage/conf/saveCmd', { form: { nginxPath: confPath } }));
      expect(saved.nginxPath).toBe(confPath);
      await apiOk(await csrfPost(page, '/adminPage/conf/decompose', { form: { decompose: 'true' } }));
      await apiOk(await csrfPost(page, '/adminPage/conf/replace', { form: {} }));

      const loaded = page.waitForResponse((r) => r.url().includes('/adminPage/conf/loadOrg'));
      await page.goto('/adminPage/conf?legacy=1');
      const fileList = (await apiOk(await loaded)).fileList;
      expect(fileList.length).toBeGreaterThan(0);

      await expect(page.locator('#orgOther .title')).toHaveText(fileList.map((f) => f.name + ' ▼'));
      const areas = page.locator('#orgOther textarea.sub');
      await expect(areas).toHaveCount(fileList.length);
      for (let i = 0; i < fileList.length; i++) {
        await expect(areas.nth(i)).toHaveValue(fileList[i].conf);
        await expect(page.locator('#orgOther .title').nth(i)).toBeVisible();
        await expect(areas.nth(i)).toBeVisible();
      }
    }, [
      async () => {
        const list = await apiOk(await page.request.get('/adminPage/server/pageData?keywords=' + serverName));
        await eachAll(list.records.filter((row) => row.serverName === serverName),
          async (r) => apiOk(await csrfPost(page, '/adminPage/server/del', { form: { id: r.id } })));
      },
      () => restoreSettings(settings),
      () => withDb((db) => {
        for (const { id } of db.prepare('SELECT id FROM bak').all()) {
          if (!before.bak.includes(id)) db.prepare('DELETE FROM bak WHERE id = ?').run(id);
        }
        for (const { id } of db.prepare('SELECT id FROM bak_sub').all()) {
          if (!before.sub.includes(id)) db.prepare('DELETE FROM bak_sub WHERE id = ?').run(id);
        }
      }),
      () => fs.rmSync(dir, { recursive: true, force: true }),
    ]);
  });

  test('legacy conf path fields render stored values as text', async ({ page }) => {
    await login(page);
    const dir = path.join(TEST_DATA_DIR, 'e633p');
    const settings = snapshotSettings(['nginxDir']);
    const evil = '"><i id=p1>';
    await withCleanup(async () => {
      fs.mkdirSync(dir, { recursive: true });
      const saved = await apiOk(await csrfPost(page, '/adminPage/conf/saveCmd', { form: { nginxDir: dir } }));
      expect(saved.nginxDir).toBe(dir);
      expect(withDb((db) => db.prepare("UPDATE setting SET value = ? WHERE key = 'nginxDir'").run(evil).changes)).toBe(1);
      await page.goto('/adminPage/conf?legacy=1');
      await expect(page.locator('#nginxDir')).toHaveValue(evil);
      await page.waitForTimeout(500);
      await expect(page.locator('#p1')).toHaveCount(0);
    }, [
      () => restoreSettings(settings),
      () => fs.rmSync(dir, { recursive: true, force: true }),
    ]);
  });

  test('template name is text in legacy server, upstream and stream pages', async ({ page }) => {
    await login(page);
    const name = '</option><img src=x onerror=window.__x=1>';
    let id;
    await withCleanup(async () => {
      await apiOk(await csrfPost(page, '/adminPage/template/addOver', {
        form: { id: '', name, groupName: 'upstream_ext', def: '', paramJson: '[]' },
      }));
      const all = await apiOk(await csrfPost(page, '/adminPage/template/getTemplate'));
      const created = all.find((t) => t.name === name);
      expect(created).toBeDefined();
      id = created.id;
      const option = page.locator(`#selectTemplateId option[value="${id}"]`);

      // 舊版選單被 layui 視窗遮住，直接派發選取與確認事件，沿用舊版的資料處理
      async function pickAndCheckRow() {
        await expect(page.locator('.tp-overlay')).toBeVisible();
        const item = page.locator('.tp-item-name').filter({ hasText: name });
        await expect(item).toHaveText(name);
        await item.dispatchEvent('click');
        await page.locator('.tp-btn-primary').dispatchEvent('click');
        await expect(page.locator('#paramList input[name="templateValue"]')).toHaveValue(id);
        await expect(page.locator('#paramList input[name="templateName"]')).toHaveValue(name);
        await expect(page.locator('#paramList tr').first().locator('td').nth(1)).toContainText(name);
        await expect(page.locator('#paramList img')).toHaveCount(0);
        await expect(page.locator('#selectTemplateId img')).toHaveCount(0);
        await page.waitForTimeout(500);
        expect(await globals(page, ['__x'])).toEqual(['undefined']);
      }

      await page.goto('/adminPage/server?legacy=1');
      await page.waitForFunction(() => typeof window.selectTemplate === 'function');
      await expect(option).toHaveText(name);
      await page.evaluate(() => add());
      await page.waitForTimeout(400);
      await page.evaluate(() => serverParam());
      await page.waitForTimeout(400);
      await page.evaluate(() => selectTemplate('paramList'));
      await pickAndCheckRow();

      await page.goto('/adminPage/upstream?legacy=1');
      await page.waitForFunction(() => typeof window.selectTemplate === 'function');
      await expect(option).toHaveText(name);
      await page.evaluate(() => add());
      await page.waitForTimeout(400);
      await page.evaluate(() => selectTemplate('paramList'));
      await pickAndCheckRow();

      await page.goto('/adminPage/stream?legacy=1');
      await page.waitForFunction(() => typeof window.selectTemplateAsStream === 'function');
      await expect(option).toHaveText(name);
      const rows = await page.locator('tbody tr').count();
      await page.evaluate(() => selectTemplateAsStream());
      await expect(page.locator('.tp-overlay')).toBeVisible();
      const streamItem = page.locator('.tp-item-name').filter({ hasText: name });
      await expect(streamItem).toHaveText(name);
      await streamItem.dispatchEvent('click');
      const reloaded = page.waitForEvent('load');
      await page.locator('.tp-btn-primary').dispatchEvent('click');
      await reloaded;
      await expect(option).toHaveText(name);
      await page.waitForTimeout(500);
      expect(await globals(page, ['__x'])).toEqual(['undefined']);
      expect(await page.locator('tbody tr').count()).toBe(rows);
    }, [
      // 依名稱清除，建立後找不到 id 也清得掉
      async () => {
        const all = await apiOk(await csrfPost(page, '/adminPage/template/getTemplate'));
        await eachAll(all.filter((row) => row.name === name),
          async (t) => apiOk(await csrfPost(page, '/adminPage/template/del', { form: { id: t.id } })));
      },
    ]);
  });

  test('legacy http page no longer loads the template picker', async ({ page }) => {
    const errors = watchErrors(page);
    const requests = [];
    page.on('request', (req) => requests.push(new URL(req.url()).pathname));
    await login(page);
    await page.goto('/adminPage/http?legacy=1');
    await expect(rowOf(page, 'e633q1')).toHaveCount(1);
    await page.waitForLoadState('networkidle');
    expect(requests.filter((p) => p.endsWith('/adminPage/template/getTemplate'))).toEqual([]);
    await expect(page.locator('script[src*="select_template.js"]')).toHaveCount(0);
    await expect(page.locator('script[src*="template-picker.js"]')).toHaveCount(0);
    await expect(page.locator('#selectTemplateId')).toHaveCount(0);

    // 每個入口都要開出自己的 page 型視窗與內容容器（layer.msg、layer.alert 不算）
    const calls = [['add()', '#windowDiv'], ["edit('e633q1')", '#windowDiv'], ['guide()', '#guideDiv'],
      ['openHttpParamPanel()', '#httpParamPanelDiv'], ['addMap()', '#blockHeader']];
    for (const [call, container] of calls) {
      await page.evaluate(() => layer.closeAll());
      await expect(page.locator('.layui-layer')).toHaveCount(0);
      await page.evaluate((expr) => window.eval(expr), call);
      await expect(page.locator('.layui-layer-page'), call).toBeVisible();
      await expect(page.locator(container), call).toBeVisible();
      if (call.startsWith('edit(')) {
        await expect(page.locator('#id')).toHaveValue('e633q1');
        await expect(page.locator('#name')).toHaveValue('e633-q1');
      }
    }
    await page.evaluate(() => layer.closeAll());
    expect(errors).toEqual([]);
  });

  test('legacy batch delete failure messages are translated', async ({ page }) => {
    await login(page);
    const original = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
    const setLang = async (lang) => {
      expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
    };
    page.on('dialog', (d) => d.accept());
    const stillThere = () => withDb((db) => db.prepare('SELECT COUNT(*) AS n FROM http WHERE id = ?').get('e633q1').n);
    await withCleanup(async () => {
      await setLang('en_US');
      const text = await messages(page);
      const errorInfo = text['commonStr.errorInfo'];
      expect(errorInfo).toBeTruthy();
      await page.goto('/adminPage/http?legacy=1');
      await expect(rowOf(page, 'e633q1')).toHaveCount(1);

      const attempt = async (handler, expected) => {
        await page.route('**/adminPage/http/del', handler);
        await withCleanup(async () => {
          await page.evaluate(() => layer.closeAll());
          await expect(page.locator('.layui-layer')).toHaveCount(0);
          await page.evaluate(() => {
            $('input[name="ids"]').prop('checked', false);
            $('input[name="ids"][value="e633q1"]').prop('checked', true);
            delMany();
          });
          await expect(page.locator('.layui-layer-content').filter({ hasText: expected })).toBeVisible();
        }, [() => page.unroute('**/adminPage/http/del', handler)]);
      };

      await attempt((r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false }) }), errorInfo);
      await attempt((r) => r.abort(), errorInfo);
      await attempt((r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, msg: 'M633' }) }), 'M633');
      expect(stillThere()).toBe(1);
    }, [() => setLang(original)]);
  });
});

// 假 nginx 固定輸出一行含標籤的錯誤；後端跳脫後，Vue 與舊頁都要還原成原字元並照常出診斷卡片。
test.describe('fake nginx round trip', () => {
  const TEXT = 'nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>';
  const DIR = path.join(TEST_DATA_DIR, 'e633rt');
  const FAKE_DIR = path.join(__dirname, 'fixtures', 'e599-tag-nginx');
  const FAKE_EXE = path.join(FAKE_DIR, process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');
  const CONF = `${DIR.replace(/\\/g, '/')}/nginx.conf`;
  let snapshot;

  test.beforeAll(async ({ browser }) => {
    snapshot = snapshotSettings(['nginxExe', 'nginxDir', 'nginxPath']);
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(CONF, 'events {\n}\nhttp {\n}\n');
    if (process.platform !== 'win32') fs.chmodSync(path.join(FAKE_DIR, 'nginx'), 0o755);
    const page = await browser.newPage();
    await withCleanup(async () => {
      await login(page);
      const form = { nginxExe: FAKE_EXE, nginxDir: DIR.replace(/\\/g, '/'), nginxPath: CONF };
      const body = await (await csrfPost(page, '/adminPage/conf/saveCmd', { form })).json();
      expect(body.success, body.msg).toBe(true);
      expect(body.obj).toEqual(form);
    }, [() => page.close()]);
  });

  test.afterAll(async () => {
    await withCleanup(async () => {}, [
      () => restoreSettings(snapshot),
      () => fs.rmSync(DIR, { recursive: true, force: true }),
    ]);
  });

  const expectEscaped = (html) => {
    expect(html).toContain('&lt;img');
    expect(html).toContain('&quot;foo&quot;');
    expect(html).not.toContain('<img');
  };

  test('checkDetail and check escape fake nginx output', async ({ page }) => {
    await login(page);
    const json = JSON.stringify({ nginxContent: Buffer.from('events {}\nhttp {\n}\n', 'utf8').toString('base64'), subContent: [], subName: [] });
    const detail = await apiOk(await csrfPost(page, '/adminPage/conf/checkDetail', { form: { json } }));
    expect(detail.passed).toBe(false);
    expect(detail.timedOut).toBe(false);
    expect(detail.html.startsWith("<span class='blue'>")).toBe(true);
    expect(detail.html).toContain('[emerg]');
    expectEscaped(detail.html);
    const check = await apiOk(await csrfPost(page, '/adminPage/conf/check', { form: { json } }));
    expect(check.startsWith("<span class='blue'>")).toBe(true);
    expectEscaped(check);
  });

  test('saveEnable precheck failure escapes fake nginx output', async ({ page }) => {
    await login(page);
    const text = await messages(page);
    const states = async () => {
      const data = await apiOk(await page.request.get('/adminPage/http/pageData'));
      return Object.fromEntries(data.groups.flatMap((g) => g.items).map((i) => [i.id, i.enable]));
    };
    const before = await states();
    const checkedIds = Object.keys(before).filter((id) => before[id]).join(',');
    const body = await (await csrfPost(page, '/adminPage/http/saveEnable', { form: { checkedIds } })).json();
    expect(body.success).toBe(false);
    expect(body.msg.startsWith(text['serverStr.httpParamPrecheckFail'])).toBe(true);
    expectEscaped(body.msg);
    expect(await states()).toEqual(before);
  });

  test('vue check dialog shows decoded output and diagnosis', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/conf');
    await page.locator('[data-action="verify"]').click();
    const body = page.locator('.conf-result-dialog .ant-modal .nginx-result-body');
    await expect(body).toContainText(TEXT);
    const shown = await body.textContent();
    expect(shown).not.toContain('&lt;');
    expect(shown).not.toContain('&quot;');
    await expect(page.locator('.diag-card code').filter({ hasText: /^foo$/ })).toHaveCount(1);
    await expect(page.locator('.conf-result-dialog .ant-modal img')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('legacy check popup shows decoded output and diagnosis', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/conf?legacy=1');
    await page.locator('button[onclick="check()"]').click();
    const content = page.locator('.layui-layer-dialog .layui-layer-content');
    await expect(content).toContainText(TEXT);
    await expect(content.locator('code').filter({ hasText: /^foo$/ })).toHaveCount(1);
    await expect(content.locator('img')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('vue param panel failure shows decoded lines', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const text = await messages(page);
    await page.goto('/adminPage/http');
    await page.locator('#app .ant-collapse').first().waitFor();
    await page.locator('[data-action="panel"]').click();
    await page.locator('.panel-row').first().waitFor();
    await page.locator('[data-action="panel-save"]').click();
    const mutex = page.locator('.ant-modal-confirm:visible').filter({ hasText: text['serverStr.httpParamMutexWarn'] });
    const body = page.locator('.ant-modal-confirm .nginx-result-body');
    // 互斥確認框與結果對話框誰先出現都可以，不用固定時間判斷
    await mutex.or(body).first().waitFor();
    if (await mutex.count() > 0) {
      await mutex.locator('.ant-btn-primary').click();
    }
    await expect(body).toContainText(TEXT);
    const shown = await body.textContent();
    expect(shown.split('\n')[0]).toBe(text['serverStr.httpParamPrecheckFail']);
    expect(shown).not.toContain('&lt;');
    await expect(body.locator('img')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('saveEnable precheck failure writes the rollback back to the database', async ({ page }) => {
    await login(page);
    const text = await messages(page);
    const RB_ID = 'e633rb';
    const enableOf = () => withDb((db) => db.prepare('SELECT enable FROM http WHERE id = ?').get(RB_ID).enable);
    let original;
    await withCleanup(async () => {
      // 自備一筆已啟用、不屬鎖定群組、非 map 區的資料，直接寫進資料庫
      withDb((db) => {
        db.prepare('DELETE FROM http WHERE id = ?').run(RB_ID);
        const now = String(Date.now());
        db.prepare('INSERT INTO http(id,name,value,seq,group_name,enable,config_mode,create_time,update_time)'
          + " VALUES(?,?,?,?,?,'1','legacy',?,?)").run(RB_ID, 'e633-rb', 'v', '900100', 'e633rb', now, now);
      });
      original = enableOf();
      const data = async () => apiOk(await page.request.get('/adminPage/http/pageData'));
      const statesOf = (d) => Object.fromEntries(d.groups.flatMap((g) => g.items).map((i) => [i.id, i.enable]));
      const first = await data();
      const before = statesOf(first);
      expect(before[RB_ID], '自備的資料要出現在面板資料且為啟用').toBe(true);
      expect(first.lockedGroups.length).toBeGreaterThan(0);
      expect(first.lockedGroups).not.toContain(first.groups.find((g) => g.items.some((i) => i.id === RB_ID)).groupName);
      // 少送這一筆，後端會把它改成停用；預檢失敗後必須寫回資料庫
      const checkedIds = Object.keys(before).filter((id) => before[id] && id !== RB_ID).join(',');
      const body = await (await csrfPost(page, '/adminPage/http/saveEnable', { form: { checkedIds } })).json();
      expect(body.success).toBe(false);
      expect(body.msg.startsWith(text['serverStr.httpParamPrecheckFail'])).toBe(true);
      expect(statesOf(await data())).toEqual(before);
      expect(enableOf()).toBe(original);
    }, [
      () => withDb((db) => {
        if (original !== undefined) db.prepare('UPDATE http SET enable = ? WHERE id = ?').run(original, RB_ID);
      }),
      () => withDb((db) => db.prepare('DELETE FROM http WHERE id = ?').run(RB_ID)),
    ]);
  });

  // 舊頁彈窗：攔截端點回後端格式（已跳脫）的內容，確認彈窗顯示還原後的原字元、不執行標籤。
  // 與後端同構：藍色 span 只包指令，結果訊息與已跳脫的指令輸出在 span 外（ConfController／HttpController）
  const OUT_LINES = 'nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;<br>';
  const MOCK_OUT = "<span class='blue'>nginx -t</span><br>result<br>" + OUT_LINES;
  const json = (payload) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });

  /** 攔截端點並記錄命中次數；回傳的 hits.count 供呼叫端確認真的走到。 */
  async function mockEndpoint(page, pattern, payload) {
    const hits = { count: 0 };
    await page.route(pattern, (route) => {
      hits.count += 1;
      return route.fulfill(json(payload));
    });
    return hits;
  }

  async function expectLegacyDecoded(page, errors, { diagnosis }) {
    const content = page.locator('.layui-layer-dialog .layui-layer-content').filter({ hasText: 'unknown directive' });
    await expect(content).toContainText(TEXT);
    const shown = await content.textContent();
    expect(shown).not.toContain('&lt;');
    expect(shown).not.toContain('&quot;');
    await expect(content.locator('img')).toHaveCount(0);
    if (diagnosis) await expect(content.locator('code').filter({ hasText: /^foo$/ })).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    expect(errors).toEqual([]);
  }

  test('legacy reload popup shows decoded output and diagnosis', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const hits = await mockEndpoint(page, '**/adminPage/conf/reload', { success: true, obj: MOCK_OUT });
    await page.goto('/adminPage/conf?legacy=1');
    await page.locator('button[onclick="reload()"]').click();
    await expectLegacyDecoded(page, errors, { diagnosis: true });
    expect(hits.count).toBe(1);
  });

  test('legacy run command popup shows decoded output and diagnosis', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const hits = await mockEndpoint(page, '**/adminPage/conf/runCmd', { success: true, obj: MOCK_OUT });
    await page.goto('/adminPage/conf?legacy=1');
    await page.locator('button[onclick="runCmd(\'cmdStart\')"]').click();
    const submit = page.locator('.layui-layer-page #cmdForm button[onclick="runCmdOver()"]');
    await submit.waitFor();
    await submit.click();
    await expectLegacyDecoded(page, errors, { diagnosis: true });
    expect(hits.count).toBe(1);
  });

  test('legacy check fallback popup shows decoded output and diagnosis', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const detail = await mockEndpoint(page, '**/adminPage/conf/checkDetail', { success: false, msg: 'no checkDetail' });
    const check = await mockEndpoint(page, '**/adminPage/conf/check', { success: true, obj: MOCK_OUT });
    await page.goto('/adminPage/conf?legacy=1');
    await page.locator('button[onclick="check()"]').click();
    await expectLegacyDecoded(page, errors, { diagnosis: true });
    expect(detail.count).toBe(1);
    expect(check.count).toBe(1);
  });

  test('legacy http param panel failure shows decoded msg', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const text = await messages(page);
    const hits = await mockEndpoint(page, '**/adminPage/http/saveEnable', { success: false, msg: 'precheck failed<br>' + OUT_LINES });
    await page.goto('/adminPage/http?legacy=1');
    await page.locator('button[onclick="openHttpParamPanel()"]').click();
    await page.locator('.layui-layer-page button[onclick="saveHttpParamPanel()"]').click();
    const mutex = page.locator('.layui-layer-dialog:visible').filter({ hasText: text['serverStr.httpParamMutexWarn'] });
    const result = page.locator('.layui-layer-dialog .layui-layer-content').filter({ hasText: 'unknown directive' });
    // 互斥確認框與結果彈窗誰先出現都可以，不用固定時間判斷
    await mutex.or(result).first().waitFor();
    if (await mutex.count() > 0) {
      await mutex.locator('.layui-layer-btn0').click();
    }
    await expectLegacyDecoded(page, errors, { diagnosis: false });
    expect(hits.count).toBe(1);
  });
});

// E-774：匯入或同步進來的 id 可以是任意字串；舊版 http 頁只能把它當文字輸出，按鈕送出的仍是原 id。
test.describe('legacy http page ids', () => {
  const PARAM = {
    html: { id: 'e773a"><img src=x onerror=window.__e773a=1>', name: 'e773-html', value: 'v1', seq: 910001 },
    amp: { id: 'e773&amp;b', name: 'e773-amp', value: 'v2', seq: 910002 },
    prev: { id: 'e773p1', name: 'e773-prev', value: 'v3', seq: 910003 },
    num: { id: '7730000000000001', name: 'e773-num', value: 'v4', seq: 910004 },
    quote: { id: "e773q');window.__e773q=1;('", name: 'e773-quote', value: 'v5', seq: 910005 },
    next: { id: 'e773p2', name: 'e773-next', value: 'v6', seq: 910006 },
  };
  const mapSeed = (id, name, seq) => ({ id, name, value: null, seq, mode: 'block', rawContent: '\ndefault 0;\n' });
  const MAP = {
    html: mapSeed('e773m"><img src=x onerror=window.__e773m=1>', 'map $http_x $e773_html', 910011),
    num: mapSeed('7730000000000002', 'map $http_x $e773_num', 910012),
    quote: mapSeed("e773n');window.__e773n=1;('", 'map $http_x $e773_quote', 910013),
    other: mapSeed('e773m1', 'map $http_x $e773_other', 910014),
  };
  const SEED_IDS = [...Object.values(PARAM), ...Object.values(MAP)].map((row) => row.id);

  function cleanupHttp() {
    withDb((db) => db.prepare(`DELETE FROM http WHERE id IN (${SEED_IDS.map(() => '?').join(',')})`).run(...SEED_IDS));
  }

  function seedHttp(rows) {
    cleanupHttp();
    withDb((db) => {
      const now = String(Date.now());
      const insert = db.prepare('INSERT INTO http(id,name,value,seq,group_name,enable,config_mode,raw_content,create_time,update_time)'
        + " VALUES(?,?,?,?,NULL,'1',?,?,?,?)");
      for (const { id, name, value, seq, mode = 'legacy', rawContent = null } of rows) {
        insert.run(id, name, value, String(seq), mode, rawContent, now, now);
      }
    });
  }

  const existingIds = (rows) => withDb((db) => rows.map((row) => row.id)
    .filter((id) => db.prepare('SELECT COUNT(*) AS n FROM http WHERE id = ?').get(id).n === 1));

  /** 點擊與讀值在同一次 evaluate 裡完成，讀到的一定是頁面重新載入之前的 window。 */
  const clickAndRead = (button, names) => button.evaluate((el, list) => {
    el.click();
    return list.map((name) => typeof window[name]);
  }, names);

  async function openLegacy(page) {
    await page.goto('/adminPage/http?legacy=1');
  }

  // id 含引號，不拿來組選擇器；一律用名稱找列
  const paramRow = (page, { name }) => page.locator('.layui-collapse tbody tr').filter({ has: page.getByText(name, { exact: true }) });
  const panelItem = (page, { name }) => page.locator('#httpParamPanelDiv label').filter({ has: page.getByText(name, { exact: true }) })
    .locator('input[name="httpParamItem"]');
  const mapRow = (page, { name }) => page.locator('#httpMapTable tbody tr').filter({ has: page.getByText(name, { exact: true }) });
  const enableSwitch = (row) => row.locator('input[name="enable"] + .layui-form-switch');

  /** 執行 action，等指定端點回應後回傳實際送出的參數（GET 取網址、POST 取表單）。 */
  async function sentParams(page, method, endpoint, action) {
    const responded = page.waitForResponse((r) => r.request().method() === method
      && new URL(r.url()).pathname === `/adminPage/http/${endpoint}`);
    await Promise.all([responded, action()]);
    const request = (await responded).request();
    return method === 'GET' ? new URL(request.url()).searchParams : new URLSearchParams(request.postData());
  }

  /** 同 sentParams，另外等操作成功後的頁面重新載入。 */
  async function sentBeforeReload(page, endpoint, action) {
    const loaded = page.waitForEvent('load');
    const [params] = await Promise.all([sentParams(page, 'POST', endpoint, action), loaded]);
    return params;
  }

  async function closeLayers(page) {
    await page.evaluate(() => layer.closeAll());
    await expect(page.locator('.layui-layer')).toHaveCount(0);
  }

  test.beforeEach(async ({ page }) => {
    await login(page);
  });
  test.afterEach(() => cleanupHttp());

  test('param ids render literally', async ({ page }) => {
    const rows = [PARAM.html, PARAM.amp];
    seedHttp(rows);
    await openLegacy(page);
    await page.waitForTimeout(500);
    expect(await globals(page, ['__e773a'])).toEqual(['undefined']);
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    for (const row of rows) {
      await expect(paramRow(page, row).locator('input[name="ids"]')).toHaveJSProperty('value', row.id);
      await expect(paramRow(page, row).locator('input[name="enable"]')).toHaveJSProperty('value', row.id);
      await expect(panelItem(page, row)).toHaveJSProperty('value', row.id);
    }
    // 含 &amp; 字樣的 id 送出時也不會被多還原一次
    const sent = await sentParams(page, 'POST', 'setEnable', () => enableSwitch(paramRow(page, PARAM.amp)).click());
    expect(sent.get('id')).toBe(PARAM.amp.id);
  });

  test('param buttons do not run script from ids', async ({ page }) => {
    seedHttp([PARAM.prev, PARAM.quote, PARAM.next]);
    let dialogs = 0;
    page.on('dialog', (dialog) => {
      dialogs += 1;
      return dialog.dismiss();
    });
    await openLegacy(page);
    const row = paramRow(page, PARAM.quote);
    const order = row.locator('button[onclick^="setOrder("]');

    expect(await clickAndRead(row.locator('button[onclick^="edit("]'), ['__e773q'])).toEqual(['undefined']);
    await expect(page.locator('#windowDiv')).toBeVisible();
    for (const button of [order.nth(0), order.nth(1)]) {
      const [types] = await Promise.all([clickAndRead(button, ['__e773q']), page.waitForEvent('load')]);
      expect(types).toEqual(['undefined']);
    }
    expect(await clickAndRead(row.locator('button[onclick^="del("]'), ['__e773q'])).toEqual(['undefined']);
    expect(dialogs).toBe(1);
  });

  for (const [label, target] of [['numeric', PARAM.num], ['quoted', PARAM.quote]]) {
    test(`param actions send the original ${label} id`, async ({ page }) => {
      const neighbours = [PARAM.prev, PARAM.next];
      seedHttp([...neighbours, target]);
      await openLegacy(page);
      const row = paramRow(page, target);
      const order = row.locator('button[onclick^="setOrder("]');

      const detail = await sentParams(page, 'GET', 'detail', () => row.locator('button[onclick^="edit("]').click());
      expect(detail.get('id')).toBe(target.id);
      await expect(page.locator('#windowDiv')).toBeVisible();
      await expect(page.locator('#name')).toHaveValue(target.name);
      await expect(page.locator('#value')).toHaveValue(target.value);
      await closeLayers(page);

      for (const [index, count] of [[0, '-1'], [1, '1']]) {
        const sent = await sentBeforeReload(page, 'setOrder', () => order.nth(index).click());
        expect(sent.get('id')).toBe(target.id);
        expect(sent.get('count')).toBe(count);
      }

      const enabled = await sentParams(page, 'POST', 'setEnable', () => enableSwitch(row).click());
      expect(enabled.get('id')).toBe(target.id);

      page.once('dialog', (dialog) => dialog.accept());
      const deleted = await sentBeforeReload(page, 'del', () => row.locator('button[onclick^="del("]').click());
      expect(deleted.get('id')).toBe(target.id);
      await expect(row).toHaveCount(0);
      expect(existingIds([...neighbours, target])).toEqual(neighbours.map((r) => r.id));
    });
  }

  test('enable panel sends the original quoted id', async ({ page }) => {
    seedHttp([PARAM.quote]);
    const text = await messages(page);
    await openLegacy(page);
    await page.locator('button[onclick="openHttpParamPanel()"]').click();
    const sent = await sentParams(page, 'POST', 'saveEnable', async () => {
      await page.locator('.layui-layer-page button[onclick="saveHttpParamPanel()"]').click();
      const dialog = page.locator('.layui-layer-dialog:visible');
      const mutex = dialog.filter({ hasText: text['serverStr.httpParamMutexWarn'] });
      // 互斥確認框與結果彈窗誰先出現都可以，不用固定時間判斷
      await dialog.first().waitFor();
      if (await mutex.count() > 0) {
        await mutex.locator('.layui-layer-btn0').click();
      }
    });
    expect(sent.get('checkedIds').split(',')).toContain(PARAM.quote.id);
  });

  test('map ids render literally', async ({ page }) => {
    seedHttp([MAP.html]);
    await openLegacy(page);
    await page.waitForTimeout(500);
    expect(await globals(page, ['__e773m'])).toEqual(['undefined']);
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    const row = mapRow(page, MAP.html);
    await expect(row).toHaveAttribute('data-map-id', MAP.html.id);
    await expect(row.locator('input[name="enable"]')).toHaveJSProperty('value', MAP.html.id);
  });

  test('map buttons do not run script from ids', async ({ page }) => {
    seedHttp([MAP.quote]);
    let dialogs = 0;
    page.on('dialog', (dialog) => {
      dialogs += 1;
      return dialog.dismiss();
    });
    await openLegacy(page);
    const row = mapRow(page, MAP.quote);
    expect(await clickAndRead(row.locator('button[onclick^="editMap("]'), ['__e773n'])).toEqual(['undefined']);
    await expect(page.locator('#blockHeader')).toBeVisible();
    expect(await clickAndRead(row.locator('button[onclick^="del("]'), ['__e773n'])).toEqual(['undefined']);
    expect(dialogs).toBe(1);
  });

  for (const [label, target] of [['numeric', MAP.num], ['quoted', MAP.quote]]) {
    test(`map actions send the original ${label} id`, async ({ page }) => {
      seedHttp([MAP.other, target]);
      await openLegacy(page);
      const row = mapRow(page, target);

      const detail = await sentParams(page, 'POST', 'mapDetail', () => row.locator('button[onclick^="editMap("]').click());
      expect(detail.get('id')).toBe(target.id);
      await expect(page.locator('#blockHeader')).toBeVisible();
      await expect(page.locator('#blockHeader')).toHaveValue(target.name);
      await page.locator('#blockClose').click();
      await expect(page.locator('#blockHeader')).toBeHidden();

      const enabled = await sentParams(page, 'POST', 'setEnable', () => enableSwitch(row).click());
      expect(enabled.get('id')).toBe(target.id);

      page.once('dialog', (dialog) => dialog.accept());
      const deleted = await sentBeforeReload(page, 'del', () => row.locator('button[onclick^="del("]').click());
      expect(deleted.get('id')).toBe(target.id);
      await expect(row).toHaveCount(0);
      expect(existingIds([MAP.other, target])).toEqual([MAP.other.id]);
    });
  }
});
