const { expect } = require('@playwright/test');

/** 掛在 spa_mount.html／basic/spa.html 的 16 個後台頁：[網址, 入口檔名（/js/spa/<入口>.js）] */
const PAGES = [
  'admin', 'basic', 'conf', 'export', 'http', 'log', 'monitor', 'operateLog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
].map(entry => [`/adminPage/${entry}`, entry]);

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

module.exports = { PAGES, expectLoadFailed };
