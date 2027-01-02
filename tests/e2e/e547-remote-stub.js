const http = require('node:http');

const { expect } = require('@playwright/test');
const { csrfPost, projectVersion, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=', 'base64');

async function startRemoteStub({ host = '127.0.0.1', version = projectVersion(), handlers = {} } = {}) {
  const calls = [];
  const routes = new Map(Object.entries(handlers));
  const server = http.createServer(async (req, res) => {
    // AppFilter forwards //adminPage/... . Keep adminPage in the path, not the URL host.
    const path = new URL(req.url.replace(/^\/+/, '/'), 'http://localhost').pathname;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    calls.push({ method: req.method, url: req.url, path, body, form: Object.fromEntries(new URLSearchParams(body)) });
    const handler = routes.get(path);
    if (handler === 'hang') return;
    if (handler) return handler(req, res, body);
    if (path === '/adminPage/login/getRemoteCode') {
      res.setHeader('Content-Type', 'image/png');
      return res.end(png);
    }
    if (path === '/adminPage/remote/readContent') return res.end('worker_processes 1;');
    const defaults = {
      '/adminPage/remote/version': { version, nginx: 1 },
      '/adminPage/login/getCredit': { success: true, obj: { creditKey: 'e547-stub', system: 'Linux' } },
      '/adminPage/login/getAuth': { success: true, obj: { auth: false } },
      '/adminPage/remote/setAsycPack': { success: true },
    };
    const value = path.startsWith('/adminPage/conf/') ? { success: true, obj: 'ok' } : defaults[path];
    res.setHeader('Content-Type', 'application/json');
    if (!value) res.statusCode = 404;
    res.end(JSON.stringify(value || { success: false }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
  const port = server.address().port;
  return {
    host, port, base: `http://${host.includes(':') ? '[' + host + ']' : host}:${port}`, calls,
    set: (path, handler) => routes.set(path, handler),
    close: () => new Promise((resolve, reject) => {
      if (!server.listening) return resolve();
      server.close(err => err ? reject(err) : resolve());
      server.closeAllConnections();
    }),
  };
}

/**
 * 登記一台替身節點並把 page 的登入切過去，跑完切回本機並刪掉節點。
 * run 收到 { stub, change, current }；current() 是 bootstrap 的 node（kind 是 local 或 remote）。
 */
async function withRemoteNode(page, run) {
  const stub = await startRemoteStub();
  const post = async (path, form) => {
    const body = await (await csrfPost(page, '/adminPage/remote/' + path, { form })).json();
    expect(body.success, `remote/${path}: ${body.msg}`).toBe(true);
  };
  const change = id => post('change', { id });
  const current = async () => (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj.node;
  let id;
  try {
    await post('addOver', {
      protocol: 'http', ip: stub.host, port: String(stub.port), descr: 'stub-' + stub.port,
      name: 'stub', pass: fixturePass('stub'), code: TEST_CAPTCHA, parentId: '',
    });
    const { data } = await (await page.request.get('/adminPage/remote/allTable')).json();
    ({ id } = data.find(row => row.ip === stub.host && row.port === stub.port));
    // 先離開監控頁，它的輪詢會在節點離線時轉走頁面
    await page.goto('about:blank');
    await change(id);
    expect((await current()).kind, 'the session must be on the node').toBe('remote');
    await run({ stub, change, current });
  } finally {
    try {
      if (id) {
        await change('local');
        await post('del', { id });
      }
    } finally {
      await stub.close();
    }
  }
}

module.exports = { startRemoteStub, withRemoteNode };
