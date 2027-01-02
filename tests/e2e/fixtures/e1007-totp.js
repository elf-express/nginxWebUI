const { expect } = require('@playwright/test');
const { apiPost } = require('../helpers');
const { totpNow } = require('./e768-totp');

/** 照使用者的流程替帳號開啟兩步驗證並回傳金鑰；api 要是超級管理員的工作階段，用的碼不影響之後登入 */
async function enableTotp(api, id) {
  // 先看 HTTP 狀態再解析，失敗訊息才不會帶出回應內容
  const post = async (action, form) => {
    const res = await apiPost(api, `/adminPage/admin/${action}`, { form });
    expect(res.status(), action).toBe(200);
    const body = await res.json();
    expect(body.success, action).toBe(true);
    return body.obj;
  };
  const { setupId, key } = await post('totpSetup', { id });
  await post('totpEnable', { id, setupId, code: totpNow(key) });
  return key;
}

module.exports = { enableTotp };
