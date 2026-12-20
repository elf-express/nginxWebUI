const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA } = require('../helpers');

const host = '127.0.0.1';
const jdk = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name;

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

async function waitForApp(app, port) {
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null || app.signalCode) throw new Error('測試用管理端啟動失敗');
    const socket = net.connect(port, host);
    try {
      await once(socket, 'connect');
      return;
    } catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error;
    } finally {
      socket.destroy();
    }
    await delay(250);
  }
  throw new Error('測試用管理端啟動逾時');
}

// 只在 loopback 終止 TLS，覆寫瀏覽器傳來的協定，原樣傳遞後端的 Set-Cookie 和 HSTS。
function tlsProxy(pfx, passphrase, port) {
  return https.createServer({ pfx, passphrase }, (req, res) => {
    const upstream = http.request({
      host, port, path: req.url, method: req.method,
      headers: { ...req.headers, 'x-forwarded-proto': 'https' },
    }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
}

// 每個情境使用獨立 SQLite 與臨時 PKCS12，私鑰不進入 Playwright 報告。
async function withAdminHttps(proxied, use) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nwui-https-')).replace(/\\/g, '/');
  const store = path.join(home, 'test.p12');
  const passphrase = randomUUID();
  let app, proxy;
  try {
    execFileSync(jdk('keytool'), [
      '-genkeypair', '-alias', 'test', '-keyalg', 'RSA', '-storetype', 'PKCS12',
      '-keystore', store, '-storepass', passphrase, '-dname', 'CN=localhost', '-validity', '1',
    ], { stdio: 'ignore' });
    const probe = net.createServer();
    const port = await listen(probe);
    await new Promise(resolve => probe.close(resolve));
    const transport = proxied ? [`--project.trustedTlsProxies=${host}`] : [
      `--server.ssl.keyStore=${store}`, '--server.ssl.keyStoreType=PKCS12',
      `--server.ssl.keyStorePassword=${passphrase}`, `--server.ssl.keyPassword=${passphrase}`,
    ];
    app = spawn(jdk('java'), [
      '-Dfile.encoding=UTF-8', `-Dgeoip.dir=${home}/geoip/`, '-jar', JAR_PATH,
      `--server.host=${host}`, `--server.port=${port}`, `--project.home=${home}/`,
      `--init.admin=${TEST_ADMIN}`, `--init.pass=${TEST_PASS}`, `--project.testCaptcha=${TEST_CAPTCHA}`,
      '--project.skipSeedFetch=true', '--project.skipGeoipFetch=true', '--project.skipAsnMetaSync=true', '--project.skipKillSelf=true',
      ...transport,
    ], { stdio: 'ignore', cwd: home });
    await once(app, 'spawn');
    await waitForApp(app, port);
    if (proxied) proxy = tlsProxy(fs.readFileSync(store), passphrase, port);
    await use(`https://${host}:${proxied ? await listen(proxy) : port}`);
  } finally {
    if (proxy) {
      proxy.close();
      proxy.closeAllConnections();
    }
    if (app?.pid && app.exitCode === null && !app.signalCode) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { withAdminHttps };
