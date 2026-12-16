const http = require('node:http');

const { projectVersion } = require('./helpers');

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
module.exports = { startRemoteStub };
