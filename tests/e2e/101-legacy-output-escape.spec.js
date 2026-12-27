// E-633、E-808：Vue 的 http、conf、upstream、stream 頁把資料庫、檔案或模板名稱當成文字顯示，不當成 HTML 執行。
// 後端指令輸出的跳脫與診斷卡片由 JUnit／Vitest 與下方 fake nginx 區塊負責。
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
const QUOTED = { id: "e773q');window.__e773q=1;('", name: 'e773-quote' };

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

const globals = (page, names) => page.evaluate((list) => list.map((n) => typeof window[n]), names);
const httpRow = (page, id) => page.locator(`tr[data-http-id="${id}"]`);
const confirmOk = (page) => page.locator('.ant-modal-confirm .ant-btn-primary');

test.describe('pages render data as text', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(() => seed());
  test.afterEach(() => withDb((db) => db.prepare('DELETE FROM http WHERE id = ?').run(QUOTED.id)));
  test.afterAll(() => cleanupSeed());

  test('http page shows injected data as text', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/http');
    const row = httpRow(page, 'e633x1');
    await expect(row.locator('td').nth(0).locator('.literal')).toHaveText(X.name);
    await expect(row.locator('td').nth(1).locator('.literal')).toHaveText(X.value);
    const titles = await page.locator('.ant-collapse-header strong').allTextContents();
    expect(titles.filter((title) => title === X.group)).toHaveLength(1);
    await expect(page.locator('#g1')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await globals(page, ['__x', '__y'])).toEqual(['undefined', 'undefined']);
    expect(errors).toEqual([]);
  });

  test('null value row still renders', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/http');
    const row = httpRow(page, 'e633nul');
    await expect(row).toHaveCount(1);
    await expect(row.locator('td').nth(0).locator('.literal')).toHaveText('e633-nul');
    await expect(row.locator('td').nth(1).locator('.literal')).toHaveText('');
    expect(errors).toEqual([]);
  });

  test('backup dialog shows time as text', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto('/adminPage/conf');
    await page.locator('[data-action="bak-open"]').click();
    // 列表依 time 由新到舊，「<」排在數字後面，所以這筆是第一列
    const first = page.locator('.ant-modal:visible tr.ant-table-row').first();
    await expect(first.locator('td').first()).toHaveText(BAK_TIME);
    await expect(page.locator('#t1')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('conf page shows sub file names as text', async ({ page }) => {
    const files = [
      { name: '<i id=n1>.conf', conf: '</textarea><img src=x onerror=window.__x=1>' },
      { name: "a');window.__q=1;('.conf", conf: 'x' },
    ];
    const body = JSON.stringify({ success: true, obj: { conf: '# main', fileList: files } });
    for (const route of ['loadConf', 'loadOrg']) {
      await page.route(`**/adminPage/conf/${route}`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body }));
    }
    const errors = watchErrors(page);
    const settings = snapshotSettings(['decompose']);
    await login(page);
    await withCleanup(async () => {
      await apiOk(await csrfPost(page, '/adminPage/conf/decompose', { form: { decompose: 'true' } }));
      await page.goto('/adminPage/conf');
      for (const side of ['.generated-subs', '.target-subs']) {
        const titles = page.locator(`${side} .sub-title`);
        await expect(titles).toHaveText(files.map((f) => f.name + ' ▼'));
        // 子檔預設收合：點開 → 收合 → 再點開，只動被點的那一個
        const editor = page.locator(`${side} .sub-file`).nth(1).locator('.CodeMirror');
        for (const open of [true, false, true]) {
          await titles.nth(1).click();
          await expect(titles.nth(1)).toHaveAttribute('aria-expanded', String(open));
          await expect(editor).toBeVisible({ visible: open });
          await expect(titles.nth(0)).toHaveAttribute('aria-expanded', 'false');
        }
        expect(await editor.evaluate((el) => el.CodeMirror.getValue())).toBe('x');
      }
      await expect(page.locator('#n1')).toHaveCount(0);
      await page.waitForTimeout(500);
      expect(await globals(page, ['__x', '__q'])).toEqual(['undefined', 'undefined']);
      expect(errors).toEqual([]);
    }, [() => restoreSettings(settings)]);
  });

  test('conf path fields render stored values as text', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const dir = path.join(TEST_DATA_DIR, 'e633p');
    const settings = snapshotSettings(['nginxDir']);
    const evil = '"><i id=p1>';
    await withCleanup(async () => {
      fs.mkdirSync(dir, { recursive: true });
      const saved = await apiOk(await csrfPost(page, '/adminPage/conf/saveCmd', { form: { nginxDir: dir } }));
      expect(saved.nginxDir).toBe(dir);
      expect(withDb((db) => db.prepare("UPDATE setting SET value = ? WHERE key = 'nginxDir'").run(evil).changes)).toBe(1);
      await page.goto('/adminPage/conf');
      await expect(page.locator('input#conf-nginxDir')).toHaveValue(evil);
      await page.waitForTimeout(500);
      await expect(page.locator('#p1')).toHaveCount(0);
      expect(errors).toEqual([]);
    }, [
      () => restoreSettings(settings),
      () => fs.rmSync(dir, { recursive: true, force: true }),
    ]);
  });

  test('template name is text in upstream and stream pickers', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const text = await messages(page);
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

      const press = (key) => page.getByRole('button', { name: text[key], exact: true }).click();
      const noScript = async () => {
        await expect(page.locator('img[src="x"]')).toHaveCount(0);
        await page.waitForTimeout(500);
        expect(await globals(page, ['__x'])).toEqual(['undefined']);
      };
      async function pick() {
        const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('.template-picker') });
        const option = modal.locator(`.template-picker [data-id="${id}"]`);
        await expect(option).toHaveText(name);
        await noScript();
        await option.click();
        await modal.locator('.ant-modal-footer .ant-btn-primary').click();
        await expect(modal).toHaveCount(0);
      }

      await page.goto('/adminPage/upstream');
      await page.locator('[data-action="add"]').click();
      await press('upstreamStr.extParam');
      await press('upstreamStr.selectTemplate');
      await pick();
      await expect(page.locator('.param-template-ref strong')).toHaveText(name);
      await noScript();

      await page.goto('/adminPage/stream');
      await press('upstreamStr.selectTemplateAsParam');
      const added = page.waitForResponse((r) => r.url().endsWith('/adminPage/stream/addTemplate'));
      await pick();
      expect((await (await added).json()).success).toBe(true);
      await noScript();
      expect(errors).toEqual([]);
    }, [
      // 依名稱清除，建立後找不到 id 也清得掉
      async () => {
        const all = await apiOk(await csrfPost(page, '/adminPage/template/getTemplate'));
        await eachAll(all.filter((row) => row.name === name),
          async (t) => apiOk(await csrfPost(page, '/adminPage/template/del', { form: { id: t.id } })));
      },
    ]);
  });

  test('delete failure messages are translated', async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const original = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
    const setLang = async (lang) => {
      expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
    };
    const stillThere = () => withDb((db) => db.prepare('SELECT COUNT(*) AS n FROM http WHERE id = ?').get('e633q1').n);
    await withCleanup(async () => {
      await setLang('en_US');
      const errorInfo = (await messages(page))['commonStr.errorInfo'];
      expect(errorInfo).toBeTruthy();
      await page.goto('/adminPage/http');

      const toast = page.locator('.ant-message-error');
      const attempt = async (handler, expected) => {
        await page.route('**/adminPage/http/del', handler);
        await withCleanup(async () => {
          await httpRow(page, 'e633q1').locator('[data-action="del"]').click();
          await confirmOk(page).click();
          await expect(toast).toHaveText(expected);
          // 等這一則消失，下一次才不會看到上一次的訊息
          await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
          await expect(toast).toHaveCount(0, { timeout: 10000 });
        }, [() => page.unroute('**/adminPage/http/del', handler)]);
      };

      await attempt((r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false }) }), errorInfo);
      await attempt((r) => r.abort(), errorInfo);
      await attempt((r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, msg: 'M633' }) }), 'M633');
      expect(stillThere()).toBe(1);
      expect(errors).toEqual([]);
    }, [() => setLang(original)]);
  });

  // 匯入或同步進來的 id 可以是任意字串，送出的必須是原 id，不執行其中的內容
  test('delete sends the original quoted id', async ({ page }) => {
    const errors = watchErrors(page);
    const stored = () => withDb((db) => db.prepare('SELECT id FROM http WHERE name = ?').all(QUOTED.name).map((r) => r.id));
    withDb((db) => {
      const now = String(Date.now());
      db.prepare('INSERT INTO http(id,name,value,seq,group_name,enable,config_mode,create_time,update_time)'
        + " VALUES(?,?,'v5','910005',NULL,'1','legacy',?,?)").run(QUOTED.id, QUOTED.name, now, now);
    });
    const [id] = stored();
    expect(id).toBe(QUOTED.id);
    await login(page);
    await page.goto('/adminPage/http');
    // id 含引號，不拿來組選擇器；用名稱找列
    const row = page.locator('tr[data-http-id]').filter({ has: page.getByText(QUOTED.name, { exact: true }) });
    await row.locator('[data-action="del"]').click();
    const deleted = page.waitForResponse((r) => r.url().endsWith('/adminPage/http/del'));
    await confirmOk(page).click();
    const response = await deleted;
    expect(new URLSearchParams(response.request().postData()).get('id')).toBe(id);
    expect((await response.json()).success).toBe(true);
    await expect(row).toHaveCount(0);
    expect(stored()).toEqual([]);
    expect(await globals(page, ['__e773q'])).toEqual(['undefined']);
    expect(errors).toEqual([]);
  });
});

// 假 nginx 固定輸出一行含標籤的錯誤；後端跳脫後，Vue 頁要還原成原字元並照常出診斷卡片。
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
});
