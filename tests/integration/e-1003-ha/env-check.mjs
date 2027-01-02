import {
  arpingVipUnused,
  docker,
  dockerExec,
  hostEpochMs,
  httpProbe,
  inspectContainer,
  keepalivedHealth,
  listContainers,
  shq,
  sshExec,
  ssListeners,
  tcpProbe,
  vipPresent,
} from './lib/hosts.mjs';

const REQUIRED_MODULE_TOKENS = [
  'stream',
  'lua',
  'headers_more',
  'geoip2',
  'brotli',
  'zstd',
  'ndk',
  'mail',
  'rtmp',
  'dynamic_upstream',
  'nchan',
  'vts',
];

async function checkHostBasics(t, cfg, host, label) {
  const hostname = await sshExec(cfg, host, 'hostname');
  t.assert(hostname.code === 0, `${label} SSH 失敗（exit ${hostname.code}）：${hostname.combined.slice(0, 200)}`);
  const dockerInfo = await docker(cfg, host, ['info', '--format', '{{.ServerVersion}} {{.OperatingSystem}}']);
  t.assert(dockerInfo.code === 0, `${label} docker 不可用：${dockerInfo.combined.slice(0, 200)}`);
  const epoch = await hostEpochMs(cfg, host);
  const skewMs = epoch === null ? null : Math.abs(epoch - Date.now());
  t.assert(skewMs !== null && skewMs < 30000, `${label} 時鐘與 Mac 差 ${skewMs}ms（需 <30000ms）`);
  return {
    host,
    label,
    hostname: hostname.out.trim(),
    docker: dockerInfo.out.trim(),
    skewMs,
  };
}

async function checkStack(t, cfg, host, label) {
  // 剛部署時 healthcheck 可能還在 starting（interval 15s），等最多 60 秒
  const names = [cfg.containers.app, cfg.containers.postgres, cfg.containers.keepalived];
  let last = {};
  for (let i = 0; i < 30; i += 1) {
    const infos = await Promise.all(names.map((name) => inspectContainer(cfg, host, name)));
    last = Object.fromEntries(names.map((name, idx) => [name, infos[idx]]));
    const allGood = names.every(
      (name) => last[name].ok && last[name].status === 'running' && last[name].health === 'healthy',
    );
    if (allGood) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const [app, pg, ka] = names.map((name) => last[name]);
  const found = await listContainers(cfg, host);
  t.assert(found.ok, `${label} 無法列出容器：${found.raw.combined.slice(0, 200)}`);
  const detail = {
    app,
    postgres: pg,
    keepalived: ka,
    all: found.containers.map((c) => `${c.name} ${c.status}`),
  };
  for (const [name, info] of [
    [cfg.containers.app, app],
    [cfg.containers.postgres, pg],
    [cfg.containers.keepalived, ka],
  ]) {
    t.assert(info.ok, `${label} 找不到容器 ${name}`);
    t.assert(info.status === 'running', `${label} 容器 ${name} 狀態是 ${info.status}`);
    t.assert(
      info.health === 'healthy',
      `${label} 容器 ${name} health 是 ${info.health}（需 healthy）`,
    );
  }
  return detail;
}

async function listNginxModules(cfg, host, label) {
  const cmd = [
    'sh -c',
    `ls -1 /usr/lib/nginx/modules/*.so 2>/dev/null; ls -1 /etc/nginx/modules/*.so 2>/dev/null`,
  ];
  const res = await dockerExec(cfg, host, cfg.containers.app, cmd);
  t.assert(res.code === 0, `${label} 列 nginx 模組失敗：${res.combined.slice(0, 200)}`);
  return [...new Set(
    res.out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((p) => p.split('/').pop()),
  )].sort();
}

async function checkNginx(t, cfg, host, label) {
  const version = await dockerExec(cfg, host, cfg.containers.app, ['nginx', '-V']);
  t.assert(version.code === 0, `${label} nginx -V 失敗：${version.combined.slice(0, 300)}`);
  const versionLine = (version.combined.match(/nginx version: [^\n]+/) || [''])[0];
  t.assert(versionLine.length > 0, `${label} nginx -V 沒有版本字串`);

  const modules = await listNginxModules(cfg, host, label);
  t.assert(modules.length >= 20, `${label} 動態 nginx 模組只有 ${modules.length} 個（需 ≥20）`);
  const joined = modules.join(' ').toLowerCase();
  const missing = REQUIRED_MODULE_TOKENS.filter((token) => !joined.includes(token));
  t.assert(missing.length === 0, `${label} 缺少 nginx 模組：${missing.join(', ')}`);

  // 所有模組一起載入的設定檢查（不碰服務的 nginx.conf）
  const conf = [
    'include /etc/nginx/modules/*.conf;',
    'events {}',
    'http {}',
    'stream {}',
    '',
  ].join('\n');
  const write2 = await sshExec(
    cfg,
    host,
    `docker exec -i ${shq(cfg.containers.app)} sh -c 'cat > /tmp/e1003-env-check-nginx.conf'`,
    { input: conf },
  );
  t.assert(write2.code === 0, `${label} 寫入 nginx 檢查設定失敗：${write2.combined.slice(0, 200)}`);
  const load = await dockerExec(cfg, host, cfg.containers.app, [
    'nginx', '-t', '-c', '/tmp/e1003-env-check-nginx.conf', '-p', '/tmp/',
  ]);
  await dockerExec(cfg, host, cfg.containers.app, ['rm', '-f', '/tmp/e1003-env-check-nginx.conf']);
  t.assert(
    load.code === 0,
    `${label} nginx 載入全部模組失敗（exit ${load.code}）：${load.combined.slice(0, 600)}`,
  );
  return { versionLine, modules, moduleCount: modules.length, loadOutput: load.combined.slice(0, 500) };
}

async function checkPorts(t, cfg, host, label) {
  const mapped = await docker(cfg, host, ['port', cfg.containers.app]);
  t.assert(mapped.code === 0, `${label} docker port 失敗：${mapped.combined.slice(0, 200)}`);
  for (const port of [cfg.sitePort, 443, cfg.mgmtPort]) {
    const re = new RegExp(`(^|\\n)\\d+/tcp -> .*:${port}$`);
    t.assert(re.test(mapped.out), `${label} 容器沒有發布埠 ${port}：${mapped.out.trim()}`);
  }
  t.assert(!/\b5432\/tcp/.test(mapped.out), `${label} postgres 5432 不應發布到主機`);

  const listeners = await ssListeners(cfg, host);
  t.assert(listeners.ok, `${label} ss -ltn 失敗`);
  for (const port of [cfg.sitePort, 443, cfg.mgmtPort]) {
    t.assert(listeners.ports.includes(port), `${label} 主機沒有監聽 ${port}（現有 ${listeners.ports.join(',')}）`);
  }
  t.assert(!listeners.ports.includes(5432), `${label} 主機監聽 5432，postgres 不應對外`);
  return { mapped: mapped.out.trim().split('\n'), listeners: listeners.ports };
}

async function checkNetwork(t, cfg) {
  const labelA = '主機';
  const labelB = '備機';
  const direct = {};
  for (const [label, host] of [[labelA, cfg.primary], [labelB, cfg.standby]]) {
    const probe = await httpProbe(host, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 6000 });
    t.assert(
      probe.connected && probe.status >= 200 && probe.status < 400,
      `${label} ${host}:${cfg.mgmtPort} 從 Mac 連不上（${probe.error || probe.status}）`,
    );
    direct[host] = { status: probe.status, durationMs: probe.durationMs };
  }

  // 兩台互連管理埠
  for (const [from, to] of [[cfg.primary, cfg.standby], [cfg.standby, cfg.primary]]) {
    const res = await sshExec(
      cfg,
      from,
      `curl -sS -o /dev/null -w '%{http_code}' --max-time 8 http://${to}:${cfg.mgmtPort}/adminPage/login`,
    );
    t.assert(
      res.code === 0 && /^(200|301|302)$/.test(res.out.trim()),
      `${from} 連 ${to}:${cfg.mgmtPort} 失敗（exit ${res.code}, http ${res.out.trim()}）：${res.err.slice(0, 200)}`,
    );
  }

  // VIP 目前不能被使用、也不能由 Mac 連到
  const vipState = {};
  for (const [label, host] of [[labelA, cfg.primary], [labelB, cfg.standby]]) {
    const present = await vipPresent(cfg, host);
    t.assert(present.ok, `${label} 查網卡位址失敗`);
    t.assert(!present.present, `${label} 網卡上已有 VIP ${cfg.vip}`);
    const arp = await arpingVipUnused(cfg, host);
    t.assert(arp.ok, `${label} 檢查 VIP 未被占用失敗：${arp.raw.slice(0, 300)}`);
    vipState[host] = { present: false, arping: arp.raw.trim() };
  }
  const tcp80 = await tcpProbe(cfg.vip, cfg.sitePort, 3000);
  t.assert(!tcp80.connected, `VIP ${cfg.vip}:${cfg.sitePort} 竟然可以連（${tcp80.error}）`);
  const tcpMgmt = await tcpProbe(cfg.vip, cfg.mgmtPort, 3000);
  t.assert(!tcpMgmt.connected, `VIP ${cfg.vip}:${cfg.mgmtPort} 竟然可以連（${tcpMgmt.error}）`);

  const ka = {};
  for (const [label, host] of [[labelA, cfg.primary], [labelB, cfg.standby]]) {
    const health = await keepalivedHealth(cfg, host);
    t.assert(health.code === 0, `${label} keepalived 容器 health 指令失敗：${health.combined.slice(0, 200)}`);
    ka[host] = 'healthy';
  }
  return { direct, vipState, keepalived: ka };
}

async function checkAdminState(t, cfg, clients) {
  const details = {};
  for (const [label, client] of [['主機', clients.primary], ['備機', clients.standby]]) {
    await client.login();
    const status = await client.statusObj();
    details[label] = {
      host: client.host,
      phase: status.phase,
      enabled: status.enabled,
      superAdmin: status.superAdmin,
      version: status.version,
      candidates: status.candidates,
      request: status.request,
    };
    t.assert(status.superAdmin === true, `${label} 登入 admin 但 status.superAdmin 不是 true`);
    t.assert(
      status.phase === 'off',
      `${label} 初始狀態 phase 是 ${status.phase}（需 off；請先重置兩台資料）`,
    );
    t.assert(status.enabled === false, `${label} 初始狀態 enabled 是 ${status.enabled}（需 false）`);
    t.assert(!status.request, `${label} 初始狀態殘留 request：${JSON.stringify(status.request)}`);
    const addrs = (status.candidates || []).map((c) => c.address);
    t.assert(
      addrs.includes(client.host),
      `${label} status.candidates 沒有本機位址 ${client.host}：${JSON.stringify(status.candidates)}`,
    );
  }
  const a = details['主機'];
  const b = details['備機'];
  t.assert(
    a.version && a.version === b.version,
    `兩台版本不同：主機 ${a.version} / 備機 ${b.version}`,
  );
  if (cfg.expectedVersion) {
    t.assert(
      a.version === cfg.expectedVersion,
      `受測版本不是預期版本（預期 ${cfg.expectedVersion}，實際 ${a.version}）`,
    );
  }
  return details;
}

/**
 * 第一步：環境檢查。任何一項不過就丟出，呼叫端不再跑功能測試。
 */
export async function runEnvCheck(t, cfg, clients) {
  const info = { hosts: {}, stack: {}, nginx: {}, ports: {}, network: {}, state: {} };

  await t.check('env.ssh-and-clock', async () => {
    info.hosts.primary = await checkHostBasics(t, cfg, cfg.primary, '主機');
    info.hosts.standby = await checkHostBasics(t, cfg, cfg.standby, '備機');
    t.assert(
      info.hosts.primary.hostname !== info.hosts.standby.hostname,
      `兩台 hostname 相同：${info.hosts.primary.hostname}`,
    );
    return `hosts ${info.hosts.primary.hostname}/${info.hosts.standby.hostname}`;
  });

  await t.check('env.docker-stack', async () => {
    info.stack.primary = await checkStack(t, cfg, cfg.primary, '主機');
    info.stack.standby = await checkStack(t, cfg, cfg.standby, '備機');
    return `containers healthy on both hosts`;
  });

  await t.check('env.nginx-modules', async () => {
    info.nginx.primary = await checkNginx(t, cfg, cfg.primary, '主機');
    info.nginx.standby = await checkNginx(t, cfg, cfg.standby, '備機');
    t.assert(
      JSON.stringify(info.nginx.primary.modules) === JSON.stringify(info.nginx.standby.modules),
      `兩台 nginx 模組清單不同`,
    );
    t.assert(
      info.nginx.primary.versionLine === info.nginx.standby.versionLine,
      `兩台 nginx 版本不同：${info.nginx.primary.versionLine} / ${info.nginx.standby.versionLine}`,
    );
    return `${info.nginx.primary.versionLine}，動態模組 ${info.nginx.primary.moduleCount} 個`;
  });

  await t.check('env.ports', async () => {
    info.ports.primary = await checkPorts(t, cfg, cfg.primary, '主機');
    info.ports.standby = await checkPorts(t, cfg, cfg.standby, '備機');
    return `80/443/${cfg.mgmtPort} published；5432 未對外`;
  });

  await t.check('env.network-and-vip-unused', async () => {
    info.network = await checkNetwork(t, cfg);
    return `兩台互連與 Mac 直連 ${cfg.mgmtPort} 正常；VIP ${cfg.vip} 未被占用`;
  });

  await t.check('env.login-and-initial-state', async () => {
    info.state = await checkAdminState(t, cfg, clients);
    return `兩台 phase=off、版本 ${info.state['主機'].version}`;
  });

  t.saveJson('env-check', info);
  return info;
}
