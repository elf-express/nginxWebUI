/**
 * E-969：17 個後台頁面殼的版面由 css/adminPage/page-shell.css 提供，class 是 page-shell、page-shell-frame、page-shell-body。
 * E-970：載入 common.html 的 20 頁，基礎樣式也由 page-shell.css 提供，不再請求 layui 與 base.css。
 *
 * 保護的行為：每個頁面殼都換成新 class，內容區的定位、層級與外框讓出的上、左、右邊界一致，HTML 不再出現 layui 的版面 class；
 * 拿掉 layui 後，字型、文字顏色、連結、清單、標題與輸入框的基礎樣式不變。
 * 為什麼單元測試抓不到：版面與樣式由頁面殼、page-shell.css 與外框的 shell.css 疊加決定，jsdom 不排版也不載入樣式檔，量不到實際結果。
 *
 * 不寫入伺服器資料，沒有要還原的東西。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const SHELL_PAGES = [
  'admin', 'basic', 'conf', 'crowdsecGuard', 'export', 'http', 'log', 'monitor', 'operateLog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
];

/** 載入 common.html 的 20 頁；登入頁要在未登入時開 */
const COMMON_PAGES = [
  ...SHELL_PAGES.map((name) => ({ name, path: `/adminPage/${name}` })),
  { name: 'login', path: '/adminPage/login', anonymous: true },
  { name: 'login/noServer', path: '/adminPage/login/noServer' },
  { name: 'log/tail', path: '/adminPage/log/tail?id=e970' },
];

/** 拿掉 layui.css 之前量到的 body 字型 */
const BODY_FONT_FAMILY = '"Helvetica Neue", Helvetica, "PingFang SC", Tahoma, Arial, sans-serif';

/** 開頁並確認停在這一頁，沒有被轉走 */
async function openPage(page, path) {
  const response = await page.goto(path);
  expect(response.status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe(path.split('?')[0]);
}

test.describe('page shell layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
  });

  for (const name of SHELL_PAGES) {
    test(`layout of ${name}`, async ({ page }) => {
      await page.goto(`/adminPage/${name}`);
      await expect(page.locator('body[data-admin-shell=active]')).toHaveCount(1);

      await expect(page.locator('body.page-shell')).toHaveCount(1);
      await expect(page.locator('body.page-shell')).toHaveCSS('overflow-x', 'hidden');

      const content = page.locator('.page-shell-frame > .page-shell-body');
      await expect(content).toHaveCount(1);
      await expect(content).toHaveCSS('position', 'absolute');
      await expect(content).toHaveCSS('z-index', '900');
      await expect(content).toHaveCSS('box-sizing', 'border-box');

      const { box, shell } = await content.evaluate((el) => {
        const { top, left, right } = el.getBoundingClientRect();
        const inset = (side) => parseFloat(document.body.style.getPropertyValue(`--admin-shell-${side}`));
        return {
          box: { top, left, right },
          shell: { top: inset('top'), left: inset('left'), right: window.innerWidth - inset('right') },
        };
      });
      expect(box).toEqual(shell);

      const html = await page.content();
      expect(html).not.toContain('layui-layout');
      expect(html).not.toContain('layui-body');
    });
  }
});

test.describe('page base styles', () => {
  for (const { name, path, anonymous } of COMMON_PAGES) {
    test(`base styles of ${name}`, async ({ page }) => {
      if (!anonymous) await login(page);
      await openPage(page, path);

      // 探針放在 body 末端，不在 Vue 掛載點裡，只吃得到全域規則
      const styles = await page.evaluate(() => {
        const root = document.createElement('div');
        root.innerHTML = '<a href="#">a</a><ul><li>li</li></ul><h1>h1</h1><p>p</p><textarea placeholder="x"></textarea>';
        const probes = [...root.children];
        document.body.append(...probes);
        const [a, ul, h1, p, textarea] = probes;
        const read = (el, props, pseudo) => {
          const computed = getComputedStyle(el, pseudo);
          return Object.fromEntries(props.map((prop) => [prop, computed.getPropertyValue(prop)]));
        };
        return {
          body: read(document.body, ['font-size', 'line-height', 'color', 'background-color', 'margin', 'font-family']),
          a: read(a, ['color', 'text-decoration-line']),
          li: read(ul.firstElementChild, ['list-style-type']),
          h1: read(h1, ['font-weight', 'margin']),
          p: read(p, ['margin']),
          textarea: read(textarea, ['resize']),
          placeholder: read(textarea, ['color'], '::placeholder'),
        };
      });

      expect(styles).toEqual({
        body: {
          'font-size': '14px', 'line-height': 'normal', color: 'rgb(20, 20, 19)', 'background-color': 'rgb(250, 249, 245)', margin: '0px',
          'font-family': BODY_FONT_FAMILY,
        },
        a: { color: 'rgb(20, 20, 19)', 'text-decoration-line': 'none' },
        li: { 'list-style-type': 'none' },
        h1: { 'font-weight': '700', margin: '0px' },
        p: { margin: '0px' },
        textarea: { resize: 'none' },
        placeholder: { color: 'rgb(110, 108, 102)' },
      });
    });
  }
});

test.describe('page stylesheets', () => {
  for (const { name, path, anonymous } of COMMON_PAGES) {
    test(`no legacy stylesheet on ${name}`, async ({ page }) => {
      if (!anonymous) await login(page);
      const legacy = [];
      const pageShell = [];
      page.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.includes('/lib/layui/') || pathname.includes('/css/adminPage/base.css')) legacy.push(pathname);
      });
      page.on('response', (response) => {
        if (new URL(response.url()).pathname === '/css/adminPage/page-shell.css') pageShell.push(response.status());
      });

      await openPage(page, path);
      // 量測按鈕在 load 之後才掛上；它的圖示以前會再去要字型
      await expect(page.locator('#specsnap-fab')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      expect(legacy).toEqual([]);
      expect(pageShell).toEqual([200]);
    });
  }
});

test.describe('measure button', () => {
  for (const { name, path, anonymous } of COMMON_PAGES) {
    test(`measure icon on ${name}`, async ({ page }) => {
      if (!anonymous) await login(page);
      await openPage(page, path);
      const button = page.locator('#specsnap-fab');
      await expect(button).toBeVisible();

      const icon = await button.evaluate((el) => {
        const [child] = el.children;
        const outer = el.getBoundingClientRect();
        const inner = child.getBoundingClientRect();
        return {
          children: [...el.children].map((node) => node.tagName.toLowerCase()),
          ariaHidden: child.getAttribute('aria-hidden'),
          size: [inner.width, inner.height],
          offset: Math.max(
            Math.abs((inner.left + inner.right) - (outer.left + outer.right)) / 2,
            Math.abs((inner.top + inner.bottom) - (outer.top + outer.bottom)) / 2,
          ),
          fill: getComputedStyle(child).fill,
        };
      });

      const { offset, ...rest } = icon;
      expect(rest).toEqual({ children: ['svg'], ariaHidden: 'true', size: [16, 16], fill: 'rgb(255, 255, 255)' });
      expect(offset).toBeLessThan(1);
      await expect(page.locator('.layui-icon')).toHaveCount(0);
    });
  }
});

test('base.css answers 404', async ({ page }) => {
  await login(page);
  const response = await page.request.get('/css/adminPage/base.css', { maxRedirects: 0 });
  expect(response.status()).toBe(404);
});
