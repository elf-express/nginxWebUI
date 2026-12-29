// E-921 E2E 共用的假 CrowdSec LAPI：登入發 token、/v1/alerts 驗 token、/v1/decisions 預設回 null、其他 404。
// 各 spec 提供 alerts(url, req)：token 通過後 /v1/alerts 回什麼；需要封鎖名單時再給 decisions(url, req)：/v1/decisions 以 200 回它的值。
// alerts 回傳 { status, body }（status 是數字的非陣列物件）時用那個狀態碼，否則當 200 的 body；各 spec 的 alert 資料都是陣列。
// body 是字串時原樣送出，其他用 JSON.stringify。
const crypto = require('crypto');
const http = require('http');

async function startFakeLapi({ alerts, decisions }) {
  const tokens = new Set();
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (code, body) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      if (url.pathname === '/v1/watchers/login') {
        const token = crypto.randomBytes(8).toString('hex');
        tokens.add(token);
        return send(200, { code: 200, expire: '2099-01-01T00:00:00Z', token });
      }
      if (url.pathname === '/v1/alerts') {
        if (!tokens.has(String(req.headers.authorization || '').replace(/^Bearer /, ''))) {
          return send(401, { message: 'Token is expired' });
        }
        const value = alerts(url, req);
        if (value && !Array.isArray(value) && typeof value.status === 'number') {
          return send(value.status, value.body);
        }
        return send(200, value);
      }
      if (url.pathname === '/v1/decisions') {
        return send(200, decisions ? decisions(url, req) : 'null');
      }
      return send(404, { message: 'not found' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

module.exports = { startFakeLapi };
