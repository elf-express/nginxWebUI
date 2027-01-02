import { execFile, spawn } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';

export function shq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * 跑 SSH 指令；回傳 {code, out, err, combined}。不丟出非 0，由呼叫者判斷。
 */
export function sshExec(cfg, host, command, { timeoutMs = 120000, input } = {}) {
  return new Promise((resolve) => {
    const args = [
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=6',
      '-o', 'ServerAliveInterval=10',
      `${cfg.sshUser}@${host}`,
      command,
    ];
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 255, out, err: `${err}${e.message}`, combined: out + err });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const exitCode = timedOut ? 124 : code ?? (signal ? 143 : 255);
      resolve({ code: exitCode, out, err, combined: out + err });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function docker(cfg, host, argv, opts = {}) {
  return sshExec(cfg, host, `docker ${argv.map(shq).join(' ')}`, opts);
}

export function dockerExec(cfg, host, container, argv, opts = {}) {
  return docker(cfg, host, ['exec', container, ...argv], opts);
}

export async function listContainers(cfg, host) {
  const res = await docker(cfg, host, ['ps', '-a', '--format', '{{.Names}}|{{.Status}}|{{.Image}}|{{.Ports}}']);
  if (res.code !== 0) return { ok: false, raw: res, containers: [] };
  const containers = res.out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, status, image, ports] = line.split('|');
      return { name, status, image, ports };
    });
  return { ok: true, containers };
}

export async function inspectContainer(cfg, host, name) {
  const res = await docker(cfg, host, [
    'inspect',
    '--format',
    '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.Config.Image}}|{{.Image}}|{{.RestartCount}}',
    name,
  ]);
  if (res.code !== 0) return { ok: false, raw: res };
  const [status, health, image, imageId, restarts] = res.out.trim().split('|');
  return { ok: true, status, health, image, imageId, restarts: Number(restarts) };
}

export async function ssListeners(cfg, host) {
  const res = await sshExec(cfg, host, 'ss -ltn');
  if (res.code !== 0) return { ok: false, raw: res, ports: [] };
  const ports = [];
  for (const line of res.out.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const local = cols[3];
    const m = local.match(/:(\d+)$/);
    if (m) ports.push(Number(m[1]));
  }
  return { ok: true, ports: [...new Set(ports)].sort((a, b) => a - b), raw: res };
}

export async function ifaceAddresses(cfg, host) {
  const res = await sshExec(cfg, host, `ip -4 -o addr show dev ${shq(cfg.nic)}`);
  if (res.code !== 0) return { ok: false, raw: res, addresses: [] };
  const addresses = [...res.out.matchAll(/inet\s+(\d+\.\d+\.\d+\.\d+)\/(\d+)/g)].map((m) => m[1]);
  return { ok: true, addresses, raw: res };
}

export async function vipPresent(cfg, host) {
  const addrs = await ifaceAddresses(cfg, host);
  return { ok: addrs.ok, present: addrs.addresses.includes(cfg.vip), addresses: addrs.addresses };
}

export async function arpingVipUnused(cfg, host) {
  const res = await dockerExec(
    cfg,
    host,
    cfg.containers.keepalived,
    ['arping', '-D', '-c', '3', '-w', '4', '-I', cfg.nic, cfg.vip],
    { timeoutMs: 30000 },
  );
  const received = res.combined.match(/Received (\d+) response/i);
  const count = received ? Number(received[1]) : null;
  return {
    ok: res.code === 0 && (count === 0 || count === null),
    code: res.code,
    received: count,
    raw: res.combined,
  };
}

export async function keepalivedHealth(cfg, host) {
  return dockerExec(cfg, host, cfg.containers.keepalived, ['/usr/local/bin/nwu-keepalived.sh', 'health'], {
    timeoutMs: 20000,
  });
}

export function tcpProbe(host, port, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (connected, error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ connected, error: error || null, durationMs: Date.now() - started });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true, null));
    socket.once('timeout', () => done(false, 'ETIMEDOUT'));
    socket.once('error', (err) => done(false, err.code || err.message));
  });
}

/**
 * 從執行測試的 Mac 對 host:port 發 HTTP 請求。連不上回 connected:false；
 * 逾時也算沒收到內容（E-1020 的「連不上」判定）。
 */
export function httpProbe(host, port, { path = '/', method = 'GET', headers = {}, timeoutMs = 5000, body } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve({ ...value, durationMs: Date.now() - started });
    };
    const req = http.request(
      { host, port, path, method, headers: { Accept: '*/*', ...headers }, timeout: timeoutMs },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (text.length < 5000) text += chunk;
        });
        res.on('end', () => finish({ connected: true, status: res.statusCode, headers: res.headers, body: text.slice(0, 3000) }));
        res.on('error', (err) => finish({ connected: false, error: err.code || err.message }));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      finish({ connected: false, error: 'ETIMEDOUT' });
    });
    req.on('error', (err) => finish({ connected: false, error: err.code || err.message }));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export async function hostSnapshot(cfg, host) {
  const [addrs, listeners, containers] = await Promise.all([
    ifaceAddresses(cfg, host),
    ssListeners(cfg, host),
    listContainers(cfg, host),
  ]);
  return {
    host,
    addresses: addrs.addresses,
    vipPresent: addrs.addresses.includes(cfg.vip),
    listeners: listeners.ports,
    containers: containers.containers,
  };
}

export async function hostUptimeSeconds(cfg, host) {
  const res = await sshExec(cfg, host, 'cat /proc/uptime');
  if (res.code !== 0) return null;
  return Math.floor(Number(res.out.trim().split(/\s+/)[0]));
}

export async function hostEpochMs(cfg, host) {
  const res = await sshExec(cfg, host, 'date +%s%3N');
  if (res.code !== 0) return null;
  const ms = Number(res.out.trim());
  return Number.isFinite(ms) ? ms : null;
}

export function execFileAsync(bin, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 120000, maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, out: stdout || '', err: stderr || '', combined: (stdout || '') + (stderr || '') });
    });
  });
}
