/**
 * E-64：管理員管理端點（/adminPage/admin/*）只給超管。
 * 受限帳號（type=1）不論帶不帶 showAdmin=true 都被拒，資料不變；超管照常可用。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, apiPost, loginAs, createLimitedAdmin, adminIdByName } = require('./helpers');
const { fixturePass } = require('./test-env');

const LIMITED = { name: 'e64-limited', pass: fixturePass('e64-limited-pass') };
const VICTIM = { name: 'e64-victim', pass: fixturePass('e64-victim-pass') };

test.describe('管理員管理端點只給超管（E-64）', () => {
  let root;
  let limitedId;
  let victimId;

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    limitedId = await createLimitedAdmin(root, LIMITED);
    victimId = await createLimitedAdmin(root, VICTIM);
  });

  test.afterAll(async () => {
    const ids = [limitedId, victimId].filter(Boolean).join(',');
    if (ids) {
      await apiPost(root, '/adminPage/admin/del', { form: { id: ids } });
    }
    await root.dispose();
  });

  for (const showAdmin of [undefined, 'true']) {
    test(`受限帳號${showAdmin ? '帶 showAdmin=true ' : ''}被拒且資料不變`, async () => {
      const limited = await loginAs(LIMITED.name, LIMITED.pass);
      expect(limited).not.toBeNull();
      const extra = showAdmin ? { showAdmin } : {};

      const attempts = [
        ['addOver', { id: limitedId, name: LIMITED.name, api: 'false', type: '0' }],
        ['changePassOver', { id: victimId, pass: fixturePass('hacked-pass'), auth: 'false' }],
        ['totpSetup', { id: victimId }],
        ['totpEnable', { id: victimId, setupId: 'e1007-no-such-setup', code: '000000' }],
        ['totpDisable', { id: victimId }],
        ['del', { id: victimId }],
        ['getMailSetting', {}],
      ];
      for (const [action, form] of attempts) {
        const body = await (await apiPost(limited, `/adminPage/admin/${action}`, { form: { ...form, ...extra } })).json();
        expect(body.success, action).toBe(false);
        expect(body.status, action).toBe('401');
        expect(body.obj ?? null, action).toBeNull();
      }
      await limited.dispose();

      // 受限帳號沒被升為超管
      const self = await (await root.get(`/adminPage/admin/detail?id=${limitedId}`)).json();
      expect(self.obj.admin.type).toBe(1);
      // 目標帳號沒被刪除、密碼沒被改
      expect(await adminIdByName(root, VICTIM.name)).toBe(victimId);
      const victim = await loginAs(VICTIM.name, VICTIM.pass);
      expect(victim).not.toBeNull();
      await victim.dispose();
    });
  }

  test('超管照常可讀郵件設定', async () => {
    const body = await (await apiPost(root, '/adminPage/admin/getMailSetting')).json();
    expect(body.success).toBe(true);
    expect(body.status).toBe('200');
  });
});
