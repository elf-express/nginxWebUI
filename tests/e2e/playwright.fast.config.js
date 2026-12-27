// 快速 / CI 回歸用設定：headless + 關閉 slowMo（繼承 base config 的其餘設定）。
// 背景：package.json 的 test:fast 原本用無效旗標 --headed=false（Playwright 不認，
//       導致套件根本跑不起來）。改用此 config 即可 headless 跑全套。
const path = require('node:path');
const base = require('./playwright.config.js');
const { shardFiles } = require('./shard-plan.js');

// 09-realip 檢查的是部署容器，另由 test:realip（playwright.realip.config.js）跑
const testIgnore = ['09-realip.spec.js'];

// CI 設 E2E_SHARD=<k>/<n>，只跑依耗時表分到第 k 片的檔（E-861）；沒設或空字串就跑全套
const shard = process.env.E2E_SHARD;
const shardMatch = shard
  ? { testMatch: shardFiles(shard, { dir: __dirname, ignore: testIgnore, weightsPath: path.join(__dirname, 'shard-weights.json') }) }
  : {};

module.exports = {
  ...base,
  ...shardMatch,
  testIgnore,
  use: {
    ...base.use,
    headless: true,
    // CI 用：成功的測試不留證據，失敗才保留（E-505：全程錄影＋trace 拖慢整套）
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    launchOptions: { ...(base.use && base.use.launchOptions ? base.use.launchOptions : {}), slowMo: 0 },
  },
};
