import crypto from 'node:crypto';
import {
  docker,
  dockerExec,
  httpProbe,
  inspectContainer,
  shq,
  sshExec,
  tcpProbe,
  vipPresent,
} from './lib/hosts.mjs';
import { NodeClient } from './lib/node-agent.mjs';
import { sleep } from './lib/harness.mjs';

const genPass = (tag) => `Td-${tag}-${crypto.randomBytes(12).toString('base64url')}Aa1`;

const M = {
  v1: 'e1003-primary-v1',
  pending: 'e1003-pending-applied',
  oldStandby: 'e1003-standby-old',
  v2: 'e1003-primary-v2',
  v3: 'e1003-primary-v3',
  pendingSync: 'e1003-pending-sync-b',
  rpHost: 'rp.test',
};

function markerReturn(text) {
  return `200 "node=${text}\\n"`;
}

function sanitizeHaBody(body) {
  if (!body || typeof body !== 'object') return body;
  const copy = { ...body };
  delete copy.msg;
  return copy;
}

function expectHaOk(res, label) {
  if (!res.ok) {
    const err = new Error(
      `${label} 失敗：http=${res.http} status=${res.body?.status} msg=${res.body?.msg ?? res.res.error ?? ''}`,
    );
    err.detail = { http: res.http, body: sanitizeHaBody(res.body), error: res.res.error };
    throw err;
  }
  return res.body;
}

function expectHaRefused(res, label) {
  if (res.ok) {
    const err = new Error(`${label} 應被拒絕但成功：${JSON.stringify(sanitizeHaBody(res.body))}`);
    err.detail = { body: res.body };
    throw err;
  }
  return res;
}

function fieldsOf(body) {
  const fields = body?.obj?.fields;
  return fields && typeof fields === 'object' ? fields : {};
}

function hasFieldError(body, field) {
  const fields = fieldsOf(body);
  return Object.prototype.hasOwnProperty.call(fields, field) && Boolean(fields[field]);
}

function up(value) {
  if (value === true) return true;
  if (typeof value === 'string') {
    return ['true', 'ok', 'up', 'running', 'active', 'healthy', 'master', 'backup'].includes(value.toLowerCase());
  }
  return false;
}

function down(value) {
  if (value === false) return true;
  if (typeof value === 'string') {
    return ['false', 'down', 'stopped', 'inactive', 'unreachable', 'unknown'].includes(value.toLowerCase());
  }
  return false;
}

/** nodes 可能是陣列或具名物件（契約待釐清）；用 ip 與 local 找，不吃死形狀 */
function findNode(status, ip, { local } = {}) {
  const nodes = status?.nodes;
  if (!nodes) return null;
  let list = [];
  if (Array.isArray(nodes)) list = nodes;
  else if (typeof nodes === 'object') list = Object.values(nodes).filter((v) => v && typeof v === 'object');
  if (ip) {
    const byIp = list.find((n) => n.ip === ip);
    if (byIp) return byIp;
  }
  if (local !== undefined) return list.find((n) => Boolean(n.local) === local) || null;
  return null;
}

async function statusOf(client) {
  const res = await client.api('remote/ha/status', {});
  if (!res.ok || !res.body?.obj) {
    throw new Error(`${client.label} status 讀取失敗：http=${res.http} msg=${res.body?.msg}`);
  }
  return res.body.obj;
}

async function waitEnabled(t, client, timeoutMs) {
  const wait = await t.waitFor(
    '主機進入 enabled',
    async () => {
      const obj = await statusOf(client);
      return obj.phase === 'enabled' && obj.enabled === true ? obj : null;
    },
    { timeoutMs, intervalMs: 1000 },
  );
  return wait;
}

async function waitDisabled(t, client, timeoutMs = 60000) {
  const wait = await t.waitFor(
    '回到未啟用（phase=off、enabled=false）',
    async () => {
      const obj = await statusOf(client);
      return obj.phase === 'off' && obj.enabled === false ? obj : null;
    },
    { timeoutMs, intervalMs: 1000 },
  );
  return wait;
}

async function waitPhase(t, client, phases, timeoutMs = 60000) {
  return t.waitFor(
    `phase 進入 ${phases.join('/')}`,
    async () => {
      const obj = await statusOf(client);
      return phases.includes(obj.phase) ? obj : null;
    },
    { timeoutMs, intervalMs: 1000 },
  );
}

async function waitVipOwner(t, cfg, ownerHost, otherHost, timeoutMs) {
  const wait = await t.waitFor(
    `VIP ${cfg.vip} 在 ${ownerHost} 且不在 ${otherHost}`,
    async () => {
      const [a, b] = await Promise.all([vipPresent(cfg, ownerHost), vipPresent(cfg, otherHost)]);
      return a.ok && a.present && b.ok && !b.present;
    },
    { timeoutMs, intervalMs: 500 },
  );
  return wait;
}

/** 依已知密碼（目前主機密碼、歷次改過、初始密碼）登入；上游單未合併時備機密碼可能還沒同步 */
function knownPasswords(cfg, ctx) {
  return [...new Set([ctx.state?.currentPass, ctx.state?.p2, ctx.state?.p1, ctx.state?.p0, cfg.adminPass].filter(Boolean))];
}

async function loginKnown(cfg, host, label, ctx) {
  const errors = [];
  for (const pass of knownPasswords(cfg, ctx)) {
    const node = new NodeClient(cfg, host, { label });
    try {
      await node.login(cfg.adminUser, pass);
      return node;
    } catch (err) {
      errors.push(String(err?.message || err).slice(0, 120));
    }
  }
  throw new Error(`${label} 用已知密碼都無法登入：${errors.join(' | ')}`);
}

/** 確認目前為已啟用主備；不是的話用正常 request/confirm 流程重新啟用（僅用 E-1004 端點） */
async function ensurePairEnabled(t, ctx) {
  const { cfg, primary } = ctx;
  await primary.relogin();
  let obj = await statusOf(primary);
  if (obj.phase === 'enabled' && obj.enabled === true) return obj;
  if (obj.phase !== 'off') {
    await primary.disableHa();
    await waitDisabled(t, primary, 60000);
  }
  const form = { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip };
  const res = await primary.requestHa(form);
  expectHaOk(res, 'ensurePairEnabled request');
  const standby = await loginKnown(cfg, cfg.standby, `${cfg.standby}(known)`, ctx);
  const confirm = await standby.confirmHa(form);
  expectHaOk(confirm, 'ensurePairEnabled confirm');
  const wait = await waitEnabled(t, primary, cfg.timeouts.enableMs);
  await waitVipOwner(t, cfg, cfg.primary, cfg.standby, 20000);
  return wait.value;
}

/** 邀請重送競態：在 primary 主機上（來源位址＝主機 IP）並行送出第一個 invite、第二個 invite 與 withdraw。 */
function inviteRaceScript(cfg, id, version, delaySeconds) {
  return `set -u
ID=${shq(id)}
VERSION=${shq(version)}
PRIMARY_IP=${shq(cfg.primary)}
STANDBY_IP=${shq(cfg.standby)}
VIP=${shq(cfg.vip)}
PORT=${shq(String(cfg.mgmtPort))}
INV="http://$STANDBY_IP:$PORT/adminPage/remote/ha/invite"
WD="http://$STANDBY_IP:$PORT/adminPage/remote/ha/withdraw"
TMP=$(mktemp -d /tmp/e1003-invite-race.XXXXXX) || { echo TMP_FAIL=1; exit 90; }
trap 'rm -rf "$TMP"' EXIT INT TERM
invite_to() {
  curl -sS --max-time 30 -o "$1" -w '%{http_code}' -X POST \\
    --data-urlencode "id=$ID" \\
    --data-urlencode "version=$VERSION" \\
    --data-urlencode "protocol=http" \\
    --data-urlencode "port=$PORT" \\
    --data-urlencode "primaryIp=$PRIMARY_IP" \\
    --data-urlencode "standbyIp=$STANDBY_IP" \\
    --data-urlencode "vip=$VIP" \\
    "$INV" 2>/dev/null
}
invite_to "$TMP/first.body" > "$TMP/first.code" &
PID=$!
sleep ${shq(delaySeconds)}
CODE2=$(invite_to "$TMP/second.body" || echo CURL_FAIL)
curl -sS --max-time 10 -o "$TMP/withdraw.body" -w '%{http_code}' -X POST \\
  --data-urlencode "id=$ID" "$WD" > "$TMP/withdraw.code" 2>/dev/null || true
wait "$PID" 2>/dev/null
FIRST_RC=$?
flag() { tr -d '[:space:]' < "$1" 2>/dev/null | sed -n 's/.*"success":\\([a-z]*\\).*/\\1/p' | head -1; }
reason() { tr -d '[:space:]' < "$1" 2>/dev/null | sed -n 's/.*"reason":"\\([^"]*\\)".*/\\1/p' | head -1; }
printf 'CODE1=%s\\n' "$(cat "$TMP/first.code" 2>/dev/null || true)"
printf 'CODE2=%s\\n' "$CODE2"
printf 'CODEWD=%s\\n' "$(cat "$TMP/withdraw.code" 2>/dev/null || true)"
printf 'FIRST_RC=%s\\n' "$FIRST_RC"
printf 'SUCCESS1=%s\\n' "$(flag "$TMP/first.body")"
printf 'REASON1=%s\\n' "$(reason "$TMP/first.body")"
printf 'SUCCESS2=%s\\n' "$(flag "$TMP/second.body")"
printf 'REASON2=%s\\n' "$(reason "$TMP/second.body")"
`;
}

async function withdrawRemote(cfg, id) {
  const script = `set -u
ID=${shq(id)}
STANDBY_IP=${shq(cfg.standby)}
PORT=${shq(String(cfg.mgmtPort))}
curl -sS --max-time 10 -o /dev/null -X POST --data-urlencode "id=$ID" \\
  "http://$STANDBY_IP:$PORT/adminPage/remote/ha/withdraw" 2>/dev/null || true
`;
  return sshExec(cfg, cfg.primary, 'sh -s', { input: script, timeoutMs: 20000 });
}

function parseKeyValues(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

async function vipServes(cfg, marker, { timeoutMs = 10000, timeoutProbe = 3000 } = {}) {
  const res = await httpProbe(cfg.vip, cfg.sitePort, { path: '/', timeoutMs: timeoutProbe });
  return res.connected && res.status === 200 && res.body.includes(marker);
}

async function waitVipServes(t, cfg, marker, timeoutMs) {
  const wait = await t.waitFor(
    `VIP:${cfg.sitePort} 回應 ${marker}`,
    async () => ((await vipServes(cfg, marker)) ? true : null),
    { timeoutMs, intervalMs: 500 },
  );
  return wait;
}

async function hostServes(cfg, host, marker, { path = '/', headers = {}, timeoutMs = 5000 } = {}) {
  const res = await httpProbe(host, cfg.sitePort, { path, headers, timeoutMs });
  return {
    ok: res.connected && res.status === 200 && res.body.includes(marker),
    res,
  };
}

async function waitHostServes(t, cfg, host, marker, { path = '/', headers = {}, timeoutMs = 60000 } = {}) {
  const wait = await t.waitFor(
    `${host}:${cfg.sitePort}${path} 回應 ${marker}`,
    async () => {
      const out = await hostServes(cfg, host, marker, { path, headers });
      return out.ok ? out.res : null;
    },
    { timeoutMs, intervalMs: 1000 },
  );
  return wait;
}

/** 備機管理埠關閉：從 Mac 打沒有任何 HTTP 回應（連線被重置或逾時都算） */
async function expectMgmtClosed(t, cfg, host, label, { headers = {} } = {}) {
  const probe = await httpProbe(host, cfg.mgmtPort, {
    path: '/adminPage/login',
    timeoutMs: 6000,
    headers,
  });
  t.assert(
    !probe.connected,
    `${label} ${host}:${cfg.mgmtPort} 應連不上，但收到 HTTP ${probe.status} body=${probe.body?.slice(0, 120)}`,
  );
  return probe;
}

async function expectMgmtOpen(t, cfg, host, label) {
  const probe = await httpProbe(host, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 8000 });
  t.assert(
    probe.connected && probe.status >= 200 && probe.status < 400,
    `${label} ${host}:${cfg.mgmtPort} 應可連，實際 ${probe.error || probe.status}`,
  );
  return probe;
}

async function waitMgmtOpen(t, cfg, host, label, timeoutMs = 30000) {
  return t.waitFor(
    `${label} ${host}:${cfg.mgmtPort} 恢復可連`,
    async () => {
      const probe = await httpProbe(host, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 4000 });
      return probe.connected && probe.status >= 200 && probe.status < 400 ? probe : null;
    },
    { timeoutMs, intervalMs: 1000 },
  );
}

async function expectSmtpSynced(t, primary, standby, { mail, mailFrom }) {
  const [pRec, sRec, pMail, sMail] = await Promise.all([
    primary.readRecipients(),
    standby.readRecipients(),
    primary.readMailSetting(),
    standby.readMailSetting(),
  ]);
  t.assert(
    (sRec.mail || '').trim() === mail.trim(),
    `備機收件人未同步：預期 ${mail}，實際 ${JSON.stringify(sRec.mail)}`,
  );
  t.assert(
    (pRec.mail || '').trim() === (sRec.mail || '').trim(),
    `兩台收件人不同：主機 ${pRec.mail} / 備機 ${sRec.mail}`,
  );
  if (mailFrom) {
    t.assert(
      sMail.mail_from === mailFrom,
      `備機 SMTP mail_from 未同步：預期 ${mailFrom}，實際 ${JSON.stringify(sMail.mail_from)}`,
    );
    t.assert(
      pMail.mail_from === sMail.mail_from,
      `兩台 mail_from 不同：${pMail.mail_from} / ${sMail.mail_from}`,
    );
  }
  for (const key of ['mail_host', 'mail_port', 'mail_user', 'mail_from', 'mail_interval']) {
    t.assert(
      pMail[key] === sMail[key],
      `兩台 SMTP ${key} 不同：主機 ${JSON.stringify(pMail[key])} / 備機 ${JSON.stringify(sMail[key])}`,
    );
  }
  return {
    mail: sRec.mail,
    mail_from: sMail.mail_from,
    mail_host: sMail.mail_host,
    mail_port: sMail.mail_port,
    mail_user: sMail.mail_user,
    mail_interval: sMail.mail_interval,
  };
}

// ---------------------------------------------------------------------------

export const SCENARIOS = [
  {
    id: 'perm-and-validation',
    title: '權限、CSRF、方法與欄位驗證（不改狀態）',
    needs: ['E-1004'],
    async run(ctx) {
      const { t, cfg, primary, standby } = ctx;
      ctx.state.p0 = cfg.adminPass;
      ctx.state.currentPass = cfg.adminPass;
      ctx.state.limitedPass = genPass('lim');

      await t.check('perm.setup-limited-users', async () => {
        for (const [label, node] of [['主機', primary], ['備機', standby]]) {
          await node.ensureUser({
            name: cfg.limitedUser,
            pass: ctx.state.limitedPass,
            type: 1,
          });
          t.log(`${label} 已建立受限帳號 ${cfg.limitedUser}`);
        }
        return '兩台各建立受限帳號（type=1）';
      });

      await t.check('perm.status-limited-hides-request', async () => {
        const limited = new NodeClient(cfg, cfg.primary, { label: `${cfg.primary}(limited)` });
        await limited.login(cfg.limitedUser, ctx.state.limitedPass);
        const obj = await statusOf(limited);
        t.assert(obj.superAdmin === false, `受限帳號 status.superAdmin 應為 false，實際 ${obj.superAdmin}`);
        t.assert(
          obj.request === null || obj.request === undefined,
          `受限帳號不應看到 request：${JSON.stringify(obj.request)}`,
        );
        t.assert(
          Array.isArray(obj.candidates || []) && (obj.candidates || []).length === 0,
          `受限帳號看不到 candidates（契約：非超管為 []），實際 ${JSON.stringify(obj.candidates)}`,
        );
        return 'superAdmin=false、request=null、candidates=[]';
      });

      await t.check('perm.limited-cannot-operate', async () => {
        const limited = new NodeClient(cfg, cfg.primary, { label: `${cfg.primary}(limited)` });
        await limited.login(cfg.limitedUser, ctx.state.limitedPass);
        const form = { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip };
        for (const [action, body] of [
          ['request', form],
          ['cancelRequest', {}],
          ['disable', {}],
        ]) {
          const res = await limited.haPost(action, body);
          t.assert(
            !res.ok,
            `受限帳號呼叫 ${action} 應被拒絕，實際 http=${res.http} body=${JSON.stringify(res.body)}`,
          );
        }
        const obj = await statusOf(primary);
        t.assert(obj.phase === 'off' && obj.enabled === false, `受限帳號操作後主機狀態被改：phase=${obj.phase}`);
        const b = await statusOf(standby);
        t.assert(b.phase === 'off' && b.enabled === false, `受限帳號操作後備機狀態被改：phase=${b.phase}`);
        return 'request/cancelRequest/disable 均被拒，兩台仍 off';
      });

      await t.check('perm.csrf-missing-403', async () => {
        const res = await primary.session.postRaw(
          '/adminPage/remote/ha/request',
          { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip },
          { csrf: false },
        );
        const body = res.json;
        t.assert(
          res.status === 403 || body?.status === '403',
          `沒有 CSRF token 呼叫 request 應回 403，實際 http=${res.status} body=${JSON.stringify(body)}`,
        );
        if (res.status === 200 && body?.success === true) {
          await primary.cancelRequestHa();
        }
        return 'HTTP 403';
      });

      await t.check('perm.get-not-allowed', async () => {
        const res = await primary.session.request('GET', '/adminPage/remote/ha/request', { csrf: false });
        t.assert(
          res.status === 405 || res.json?.status === '405',
          `GET 呼叫主備操作端點應回 405，實際 http=${res.status} body=${res.text.slice(0, 120)}`,
        );
        return 'HTTP 405';
      });

      await t.check('perm.credit-key-rejected', async () => {
        const res = await primary.requestHa({
          primaryIp: cfg.primary,
          standbyIp: cfg.standby,
          vip: cfg.vip,
          creditKey: 'td-dummy-credit-key',
        });
        expectHaRefused(res, 'request 帶 creditKey');
        const cancel = await primary.haPost('cancelRequest', { creditKey: 'td-dummy-credit-key' });
        expectHaRefused(cancel, 'cancelRequest 帶 creditKey');
        const obj = await statusOf(primary);
        t.assert(obj.phase === 'off', `帶 creditKey 被拒後主機仍應 off，實際 ${obj.phase}`);
        const b = await statusOf(standby);
        t.assert(b.phase === 'off', `帶 creditKey 被拒後備機仍應 off，實際 ${b.phase}`);
        return 'request/cancelRequest 帶 creditKey 被拒，狀態 off';
      });

      await t.check('perm.field-validation', async () => {
        const cases = [
          {
            name: '空欄位',
            form: {},
            check: (body) => Object.keys(fieldsOf(body)).length > 0 || Boolean(body?.msg),
          },
          {
            name: '主 IP 不是本機位址',
            form: { primaryIp: cfg.standby, standbyIp: '192.0.2.99', vip: cfg.vip },
            check: (body) => hasFieldError(body, 'primaryIp') || Boolean(body?.msg),
          },
          {
            name: '備 IP 是本機位址',
            form: { primaryIp: cfg.primary, standbyIp: cfg.primary, vip: cfg.vip },
            check: (body) => hasFieldError(body, 'standbyIp') || Boolean(body?.msg),
          },
          {
            name: 'VIP 與主機位址相同',
            form: { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.primary },
            check: (body) => hasFieldError(body, 'vip') || Boolean(body?.msg),
          },
          {
            name: 'VIP 非 IPv4',
            form: { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: 'not-an-ip' },
            check: (body) => hasFieldError(body, 'vip') || Boolean(body?.msg),
          },
          {
            name: '三值相同',
            form: { primaryIp: cfg.primary, standbyIp: cfg.primary, vip: cfg.primary },
            check: (body) => Object.keys(fieldsOf(body)).length > 0 || Boolean(body?.msg),
          },
        ];
        const details = [];
        for (const item of cases) {
          const res = await primary.requestHa(item.form);
          expectHaRefused(res, item.name);
          t.assert(item.check(res.body), `${item.name}：錯誤回應沒有欄位或訊息：${JSON.stringify(res.body)}`);
          const a = await statusOf(primary);
          t.assert(a.phase === 'off' && a.enabled === false, `${item.name}：主機被改了 phase=${a.phase}`);
          const b = await statusOf(standby);
          t.assert(b.phase === 'off' && b.enabled === false, `${item.name}：備機被改了 phase=${b.phase}`);
          details.push(`${item.name}→拒`);
        }
        return details.join('、');
      });
    },
  },

  {
    id: 'request-cancel-and-confirm-mismatch',
    title: '備機確認流程：要求、欄位不符、取消後再確認、權限',
    needs: ['E-1004'],
    async run(ctx) {
      const { t, cfg, primary, standby } = ctx;
      const form = { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip };

      await t.check('req.baseline-applied', async () => {
        for (const node of [primary, standby]) {
          await node.applyConfig();
        }
        return '兩台套用一次基線設定（建立已套用基準）';
      });

      await t.check('req.request-pending', async () => {
        const res = await primary.requestHa(form);
        const body = expectHaOk(res, 'request');
        t.assert(body.obj?.phase === 'pending', `request 成功後 phase 應 pending，實際 ${body.obj?.phase}`);
        t.assert(
          Object.keys(fieldsOf(body)).length === 0,
          `request 成功時 fields 應為空，實際 ${JSON.stringify(fieldsOf(body))}`,
        );
        const a = await statusOf(primary);
        t.assert(a.phase === 'pending', `主機 status.phase 應 pending，實際 ${a.phase}`);
        t.assert(a.enabled === false, '要求中 enabled 應為 false');
        t.assert(a.request?.standbyIp === cfg.standby, `主機 request.standbyIp 應為備機 IP：${JSON.stringify(a.request)}`);
        t.assert(
          typeof a.request?.remainingSeconds === 'number' &&
            a.request.remainingSeconds > 0 &&
            a.request.remainingSeconds <= 1800,
          `remainingSeconds 不合理：${JSON.stringify(a.request)}`,
        );
        const b = await statusOf(standby);
        t.assert(b.phase === 'incoming', `備機 status.phase 應 incoming，實際 ${b.phase}`);
        t.assert(b.request?.requesterIp === cfg.primary, `備機 request.requesterIp 應為主機：${JSON.stringify(b.request)}`);
        t.assert(!('standbyIp' in (b.request || {})), `備機 incoming 不應揭露 standbyIp：${JSON.stringify(b.request)}`);
        t.assert(!('vip' in (b.request || {})), `備機 incoming 不應揭露 VIP：${JSON.stringify(b.request)}`);
        t.assert(
          typeof b.request?.remainingSeconds === 'number' &&
            b.request.remainingSeconds > 0 &&
            b.request.remainingSeconds <= 1800,
          `備機 remainingSeconds 不合理：${JSON.stringify(b.request)}`,
        );
        t.assert((b.candidates || []).some((c) => c.address === cfg.standby), '備機 candidates 沒有本機位址');
        for (const host of [cfg.primary, cfg.standby]) {
          const vip = await vipPresent(cfg, host);
          t.assert(!vip.present, `要求中 ${host} 不應持有 VIP`);
        }
        return `pending/incoming，remainingSeconds=${a.request.remainingSeconds}`;
      });

      await t.check('req.limited-cannot-confirm', async () => {
        const limited = new NodeClient(cfg, cfg.standby, { label: `${cfg.standby}(limited)` });
        await limited.login(cfg.limitedUser, ctx.state.limitedPass);
        const res = await limited.confirmHa(form);
        expectHaRefused(res, '受限帳號 confirm');
        const b = await statusOf(standby);
        t.assert(b.phase === 'incoming', `受限帳號 confirm 被拒後備機應仍 incoming，實際 ${b.phase}`);
        const a = await statusOf(primary);
        t.assert(a.phase === 'pending', `受限帳號 confirm 被拒後主機應仍 pending，實際 ${a.phase}`);
        return '受限帳號 confirm 被拒';
      });

      await t.check('req.confirm-credit-key-rejected', async () => {
        const res = await standby.confirmHa({ ...form, creditKey: 'td-dummy-credit-key' });
        expectHaRefused(res, 'confirm 帶 creditKey');
        const b = await statusOf(standby);
        t.assert(b.phase === 'incoming', `帶 creditKey confirm 被拒後備機應仍 incoming，實際 ${b.phase}`);
        return 'confirm 帶 creditKey 被拒';
      });

      await t.check('req.confirm-mismatch-fields', async () => {
        const wrongVip = await standby.confirmHa({ ...form, vip: '192.168.25.99' });
        expectHaRefused(wrongVip, 'confirm VIP 不符');
        t.assert(
          hasFieldError(wrongVip.body, 'vip'),
          `VIP 不符應指出 vip 欄：${JSON.stringify(wrongVip.body)}`,
        );
        let b = await statusOf(standby);
        t.assert(b.phase === 'incoming', `VIP 不符後要求應保留（incoming），實際 ${b.phase}`);

        const wrongPrimary = await standby.confirmHa({ ...form, primaryIp: '192.168.25.154' });
        expectHaRefused(wrongPrimary, 'confirm 主 IP 不符');
        t.assert(
          hasFieldError(wrongPrimary.body, 'primaryIp'),
          `主 IP 不符應指出 primaryIp 欄：${JSON.stringify(wrongPrimary.body)}`,
        );

        const wrongStandby = await standby.confirmHa({ ...form, standbyIp: cfg.primary });
        expectHaRefused(wrongStandby, 'confirm 備 IP 不符');
        t.assert(
          hasFieldError(wrongStandby.body, 'standbyIp'),
          `備 IP 不符應指出 standbyIp 欄：${JSON.stringify(wrongStandby.body)}`,
        );
        b = await statusOf(standby);
        t.assert(b.phase === 'incoming', `欄位不符後要求應保留（incoming），實際 ${b.phase}`);
        const a = await statusOf(primary);
        t.assert(a.phase === 'pending', `欄位不符後主機應仍 pending，實際 ${a.phase}`);
        for (const host of [cfg.primary, cfg.standby]) {
          const vip = await vipPresent(cfg, host);
          t.assert(!vip.present, `欄位不符後 ${host} 不應持有 VIP`);
        }
        await expectMgmtOpen(t, cfg, cfg.standby, '備機（確認前管理埠應開放）');
        return 'vip/primaryIp/standbyIp 各指出欄位，要求保留、未啟用';
      });

      await t.check('req.cancel-and-confirm-after-cancel', async () => {
        const cancel = await primary.cancelRequestHa();
        const body = expectHaOk(cancel, 'cancelRequest');
        t.assert(body.obj?.phase === 'off', `cancelRequest 成功後 phase 應 off，實際 ${body.obj?.phase}`);
        const a = await statusOf(primary);
        t.assert(a.phase === 'off' && a.enabled === false, `取消後主機應 off，實際 phase=${a.phase}`);
        t.assert(
          a.lastResult?.type === 'cancelled',
          `取消後 lastResult.type 應 cancelled：${JSON.stringify(a.lastResult)}`,
        );
        t.assert(
          a.lastResult?.cause === null || a.lastResult?.cause === undefined,
          `cancelled 的 cause 應為 null：${JSON.stringify(a.lastResult)}`,
        );
        t.assert(
          a.lastResult?.standbyWritten === false,
          `cancelled 的 standbyWritten 應 false：${JSON.stringify(a.lastResult)}`,
        );
        const bWait = await t.waitFor(
          '備機要求被撤回（phase=off）',
          async () => {
            const b = await statusOf(standby);
            return b.phase === 'off' && b.enabled === false ? b : null;
          },
          { timeoutMs: 20000, intervalMs: 1000 },
        );
        t.log(`撤回後備機 lastResult=${JSON.stringify(bWait.value.lastResult)}`);
        const retry = await standby.confirmHa(form);
        expectHaRefused(retry, '取消後再 confirm');
        const b = await statusOf(standby);
        t.assert(b.phase === 'off', `取消後 confirm 被拒，備機應仍 off，實際 ${b.phase}`);
        const a2 = await statusOf(primary);
        t.assert(a2.phase === 'off' && a2.enabled === false, '取消後再 confirm 不應建立新要求');
        for (const host of [cfg.primary, cfg.standby]) {
          const vip = await vipPresent(cfg, host);
          t.assert(!vip.present, `取消後 ${host} 不應持有 VIP`);
        }
        t.log(`備機拒絕訊息：${retry.body?.msg ?? '(無)'}`);
        return `lastResult=cancelled，取消後再確認被拒（${retry.body?.msg ?? 'msg 無'}）`;
      });
    },
  },

  {
    id: 'invite-retry-race',
    title: '邀請重送競態：探測期間第二邀請回檢查中、撤回先到時備機不留下待確認紀錄',
    needs: ['E-1004'],
    async run(ctx) {
      const { t, cfg, primary, standby } = ctx;
      await t.check(
        'invite-race.withdraw-during-probe',
        async () => {
          const beforeP = await statusOf(primary);
          const beforeS = await statusOf(standby);
          t.assert(
            beforeP.phase === 'off' && beforeP.enabled === false,
            `邀請競態前主機應 off，實際 ${beforeP.phase}/${beforeP.enabled}`,
          );
          t.assert(
            beforeS.phase === 'off' && beforeS.enabled === false,
            `邀請競態前備機應 off，實際 ${beforeS.phase}/${beforeS.enabled}`,
          );
          t.assert(typeof beforeP.version === 'string' && beforeP.version.length > 0, '主機 status 缺 version');
          const delays = ['0.25', '0.08', '0.02'];
          let id = null;
          let lastOut = null;
          let usedDelay = null;
          try {
            for (const delay of delays) {
              usedDelay = delay;
              id = crypto.randomBytes(16).toString('hex');
              const res = await sshExec(cfg, cfg.primary, 'sh -s', {
                input: inviteRaceScript(cfg, id, beforeP.version, delay),
                timeoutMs: 45000,
              });
              t.assert(
                res.code === 0,
                `邀請競態腳本在 primary 執行失敗 exit=${res.code}：${res.err.slice(0, 300)}`,
              );
              const out = parseKeyValues(res.out);
              lastOut = out;
              if (
                !(out.CODE2 === '200' && out.SUCCESS2 === 'false' && out.REASON2 === 'remoteStr.haChecking')
              ) {
                // 探測可能在第二個邀請前就完成；撤回清掉這輪留下來的東西，換更短間隔再試。
                await withdrawRemote(cfg, id).catch(() => {});
                await t.waitFor(
                  '邀請競態重試前：兩台回到 off',
                  async () => {
                    const [p, s] = await Promise.all([statusOf(primary), statusOf(standby)]);
                    const pOk = p.phase === 'off' && p.enabled === false && (p.request === null || p.request === undefined);
                    const sOk = s.phase === 'off' && s.enabled === false && (s.request === null || s.request === undefined);
                    return pOk && sOk ? true : null;
                  },
                  { timeoutMs: 10000, intervalMs: 300, required: false },
                );
                id = null;
                continue;
              }
            await sleep(300);
            const pAfter = await statusOf(primary);
            const sAfter = await statusOf(standby);
            const pClean =
              pAfter.phase === 'off' &&
              pAfter.enabled === false &&
              (pAfter.request === null || pAfter.request === undefined);
            const sClean =
              sAfter.phase === 'off' &&
              sAfter.enabled === false &&
              (sAfter.request === null || sAfter.request === undefined);
            if (!pClean || !sClean) {
              const requestInfo = sAfter.request
                ? {
                    requesterMatchesPrimary: sAfter.request.requesterIp === cfg.primary,
                    remainingSeconds: sAfter.request.remainingSeconds,
                    hasStandbyIp: Object.prototype.hasOwnProperty.call(sAfter.request, 'standbyIp'),
                    hasVip: Object.prototype.hasOwnProperty.call(sAfter.request, 'vip'),
                  }
                : null;
              const err = new Error(
                `E-1004 邀請重送競態重現：撤回後兩台狀態不一致（primary ${pAfter.phase}/request=${Boolean(pAfter.request)}，standby ${sAfter.phase}/request=${Boolean(sAfter.request)}）`,
              );
              err.detail = {
                steps: [
                  'primary 來源送出第一個 /ha/invite（隨機 id）',
                  `約 ${usedDelay}s 後同一來源再送同 id /ha/invite，回 remoteStr.haChecking`,
                  '探測期間送出 /ha/withdraw 同 id',
                  '等第一個 invite 完成後讀兩台 status',
                ],
                firstInvite: { http: out.CODE1, success: out.SUCCESS1, reason: out.REASON1 },
                secondInvite: { http: out.CODE2, success: out.SUCCESS2, reason: out.REASON2 },
                primary: { phase: pAfter.phase, request: Boolean(pAfter.request) },
                standby: { phase: sAfter.phase, request: requestInfo },
              };
              throw err;
            }
            return `第二邀請在探測期間回 remoteStr.haChecking；撤回後兩台皆 off 且備機無待確認紀錄（第一個 invite HTTP=${out.CODE1} success=${out.SUCCESS1}）`;
            }
            t.assert(
              false,
              `重試 ${delays.length} 次都無法在備機探測期間送出第二個邀請取得 remoteStr.haChecking（最後一次 HTTP=${lastOut?.CODE2} success=${lastOut?.SUCCESS2} reason=${lastOut?.REASON2}）`,
            );
          } finally {
            if (id) {
              await withdrawRemote(cfg, id).catch(() => {});
              await t.waitFor(
                '邀請競態清場：兩台回到 off',
                async () => {
                  const [p, s] = await Promise.all([statusOf(primary), statusOf(standby)]);
                  const pOk =
                    p.phase === 'off' && p.enabled === false && (p.request === null || p.request === undefined);
                  const sOk =
                    s.phase === 'off' && s.enabled === false && (s.request === null || s.request === undefined);
                  return pOk && sOk ? true : null;
                },
                { timeoutMs: 10000, intervalMs: 500, required: false },
              );
            }
          }
        },
        { required: false },
      );
    },
  },

  {
    id: 'enable-and-initial-sync',
    title: '首次啟用：未套用擋下、備機確認、設定/帳號/SMTP 同步、關閉管理埠',
    needs: ['E-1004'],
    async run(ctx) {
      const { t, cfg, primary, standby } = ctx;
      const form = { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip };
      const smtpPrimary = {
        host: 'smtp.primary.test',
        port: 2525,
        user: 'primary-user',
        from: 'primary@td.test',
        pass: genPass('mail'),
        ssl: 'false',
        interval: '30',
      };
      const smtpStandbyOld = {
        host: 'smtp.old.test',
        port: 2526,
        user: 'old-user',
        from: 'old@td.test',
        pass: genPass('oldmail'),
        ssl: 'false',
        interval: '30',
      };
      ctx.state.smtpPrimary = smtpPrimary;
      ctx.state.mailFrom = smtpPrimary.from;
      ctx.state.mailR1 = 'p1-recipient@td.test';

      await t.check('enabled.setup-primary-config-and-password', async () => {
        ctx.state.p1 = genPass('admin1');
        await primary.changeAdminPassword(cfg.adminUser, ctx.state.p1);
        ctx.state.currentPass = ctx.state.p1;
        await primary.relogin(); // 確認新密碼可登入
        await primary.addServer({
          listen: '80',
          serverName: '',
          def: 1,
          returnValue: markerReturn(M.v1),
          descr: 'E-1003 預設站台',
        });
        await primary.applyConfig();
        const served = await hostServes(cfg, cfg.primary, M.v1);
        t.assert(served.ok, `主機套用後 :80 應回應 ${M.v1}，實際 ${served.res.status} ${served.res.body?.slice(0, 120)}`);

        // 儲存但目前不套用，用來驗「主機有未套用的修改 → request 不送出」
        await primary.addServer({
          listen: '80',
          serverName: 'pending.test',
          def: 0,
          returnValue: markerReturn(M.pending),
          descr: 'E-1003 未套用測試站台',
        });
        const before = await httpProbe(cfg.primary, cfg.sitePort, {
          path: '/',
          headers: { Host: 'pending.test' },
        });
        t.assert(
          before.connected && !before.body.includes(M.pending),
          `尚未套用時 pending.test 不應生效，實際 status=${before.status} body=${before.body?.slice(0, 120)}`,
        );

        await primary.saveSmtp(smtpPrimary);
        await primary.saveRecipients({ mail: ctx.state.mailR1, nginxMonitor: 'false' });
        const readBack = await primary.readRecipients();
        t.assert(
          (readBack.mail || '').trim() === ctx.state.mailR1,
          `主機收件人儲存後讀回不符：${JSON.stringify(readBack)}`,
        );
        return `admin 密碼已改、v1 已套用、pending.test 未套用、SMTP 已儲存`;
      });

      await t.check('enabled.setup-standby-old-data', async () => {
        await standby.login(cfg.adminUser, ctx.state.p0);
        await standby.addServer({
          listen: '80',
          serverName: '',
          def: 1,
          returnValue: markerReturn(M.oldStandby),
          descr: 'E-1003 備機舊設定',
        });
        await standby.applyConfig();
        const served = await hostServes(cfg, cfg.standby, M.oldStandby);
        t.assert(served.ok, `備機舊站台應回應 ${M.oldStandby}，實際 ${served.res.status}`);
        await standby.saveSmtp(smtpStandbyOld);
        await standby.saveRecipients({ mail: 'old-recipient@td.test', nginxMonitor: 'false' });
        const readBack = await standby.readRecipients();
        t.assert(
          (readBack.mail || '').trim() === 'old-recipient@td.test',
          `備機舊收件人讀回不符：${JSON.stringify(readBack)}`,
        );
        return '備機舊站台與舊 SMTP 就緒';
      });

      await t.check(
        'enabled.unapplied-blocks-request',
        async () => {
        const res = await primary.requestHa(form);
        expectHaRefused(res, '有未套用修改時 request');
        t.assert(Boolean(res.body?.msg), `未套用被拒應有訊息：${JSON.stringify(res.body)}`);
        const a = await statusOf(primary);
        t.assert(a.phase === 'off' && a.enabled === false, `未套用被拒後主機應 off，實際 ${a.phase}`);
        const b = await statusOf(standby);
        t.assert(b.phase === 'off', `未套用被拒後備機應 off，實際 ${b.phase}`);
        return `被拒：${res.body.msg}`;
        },
        { needs: ['E-1010'] },
      );

      await t.check('enabled.apply-then-request', async () => {
        await primary.applyConfig();
        await waitHostServes(t, cfg, cfg.primary, M.pending, {
          path: '/',
          headers: { Host: 'pending.test' },
          timeoutMs: 10000,
        });
        const res = await primary.requestHa(form);
        const body = expectHaOk(res, 'request（套用後）');
        t.assert(body.obj?.phase === 'pending', `request 成功後 phase 應 pending，實際 ${body.obj?.phase}`);
        const a = await statusOf(primary);
        t.assert(a.lastResult === null, `成功送出後 lastResult 應清為 null，實際 ${JSON.stringify(a.lastResult)}`);
        const b = await statusOf(standby);
        t.assert(b.phase === 'incoming', `備機應 incoming，實際 ${b.phase}`);
        return '套用後 request 成功，lastResult 清空';
      });

      await t.check('enabled.confirm-and-enable', async () => {
        const started = Date.now();
        const res = await standby.confirmHa(form);
        const body = expectHaOk(res, 'confirm');
        t.assert(
          ['confirmed', 'enabling', 'enabled'].includes(body.obj?.phase),
          `confirm 成功後 phase 應為 confirmed/enabling/enabled，實際 ${body.obj?.phase}`,
        );
        const wait = await waitEnabled(t, primary, cfg.timeouts.enableMs);
        t.assert(
          Date.now() - started <= cfg.timeouts.enableMs,
          `啟用超過 ${cfg.timeouts.enableMs}ms`,
        );
        const vipWait = await waitVipOwner(t, cfg, cfg.primary, cfg.standby, 15000);
        t.log(`confirm→enabled 共 ${Date.now() - started}ms；VIP 在 primary（${vipWait.elapsedMs}ms 內觀察到）`);
        return `confirm 回 ${body.obj?.phase}，${Date.now() - started}ms 後 enabled，VIP 在 primary`;
      });

      await t.check('enabled.status-contract', async () => {
        const obj = await statusOf(primary);
        t.assert(obj.phase === 'enabled', `phase 應 enabled，實際 ${obj.phase}`);
        t.assert(obj.enabled === true, 'enabled 應 true');
        t.assert(obj.role === 'master', `role 應 master，實際 ${obj.role}`);
        t.assert(obj.vip === cfg.vip, `vip 應 ${cfg.vip}，實際 ${obj.vip}`);
        t.assert(obj.peerIp === cfg.standby, `peerIp 應 ${cfg.standby}，實際 ${obj.peerIp}`);
        t.assert(obj.selfIp === cfg.primary, `selfIp 應 ${cfg.primary}，實際 ${obj.selfIp}`);
        t.assert(
          String(obj.state || '').toUpperCase() === 'MASTER',
          `state 應 MASTER，實際 ${obj.state}`,
        );
        t.assert(obj.vipHere === true, 'vipHere 應 true');
        t.assert(obj.request === null || obj.request === undefined, '啟用後 request 應為 null');
        t.assert(obj.peer?.reachable === true, `peer.reachable 應 true：${JSON.stringify(obj.peer)}`);
        t.assert(obj.peer?.enabled === true, `peer.enabled 應 true：${JSON.stringify(obj.peer)}`);
        t.assert(obj.peer?.role === 'backup', `peer.role 應 backup：${JSON.stringify(obj.peer)}`);
        t.assert(
          String(obj.peer?.state || '').toUpperCase() === 'BACKUP',
          `peer.state 應 BACKUP：${JSON.stringify(obj.peer)}`,
        );
        t.assert(obj.peer?.vipHere === false, `peer.vipHere 應 false：${JSON.stringify(obj.peer)}`);
        t.assert(obj.peer?.version === obj.version, `peer.version 與主機不同：${obj.peer?.version}/${obj.version}`);
        return `enabled、state=MASTER、peer=backup、ready、version ${obj.version}`;
      });

      await t.check(
        'enabled.status-sync',
        async () => {
          const obj = await statusOf(primary);
          t.assert(obj.configSame === 'same', `configSame 應 same，實際 ${obj.configSame}`);
          t.assert(obj.sync?.state === 'same', `sync.state 應 same，實際 ${JSON.stringify(obj.sync)}`);
          t.assert(obj.sync?.mailPending === false, `sync.mailPending 應 false，實際 ${JSON.stringify(obj.sync)}`);
          return 'sync.state=same、mailPending=false';
        },
        { needs: ['E-1010'] },
      );

      await t.check(
        'enabled.status-heartbeat-and-nodes',
        async () => {
          const obj = await statusOf(primary);
          t.assert(obj.vipAt === 'primary', `vipAt 應 primary，實際 ${obj.vipAt}`);
          t.assert(obj.heartbeat?.connected === true, `heartbeat.connected 應 true：${JSON.stringify(obj.heartbeat)}`);
          t.assert(typeof obj.heartbeat?.ms === 'number', `heartbeat.ms 應為數字：${JSON.stringify(obj.heartbeat)}`);
          t.assert(
            typeof obj.heartbeat?.downSeconds === 'number' && obj.heartbeat.downSeconds === 0,
            `heartbeat.downSeconds 應 0：${JSON.stringify(obj.heartbeat)}`,
          );
          const localNode = findNode(obj, cfg.primary, { local: true });
          const peerNode = findNode(obj, cfg.standby, { local: false });
          t.assert(localNode, `nodes 找不到主機自己：${JSON.stringify(obj.nodes)}`);
          t.assert(peerNode, `nodes 找不到備機：${JSON.stringify(obj.nodes)}`);
          t.assert(localNode.local === true, `主機節點 local 應 true：${JSON.stringify(localNode)}`);
          t.assert(!peerNode.local, `備機節點 local 應 false：${JSON.stringify(peerNode)}`);
          t.assert(localNode.reachable === true && peerNode.reachable === true, `nodes 應都 reachable：${JSON.stringify(obj.nodes)}`);
          t.assert(up(localNode.nginx) && up(peerNode.nginx), `nodes nginx 狀態異常：${JSON.stringify(obj.nodes)}`);
          t.assert(up(localNode.keepalived) && up(peerNode.keepalived), `nodes keepalived 狀態異常：${JSON.stringify(obj.nodes)}`);
          t.assert(Boolean(localNode.updatedAt || peerNode.updatedAt), 'nodes 應有 updatedAt');
          return `vipAt=primary、heartbeat ${obj.heartbeat.ms}ms、nodes 皆正常`;
        },
        { needs: ['E-1018'] },
      );

      await t.check('enabled.vip-and-primary-site', async () => {
        const vip = await hostServes(cfg, cfg.vip, M.v1);
        t.assert(vip.ok, `VIP:${cfg.sitePort} 應由主機回應 ${M.v1}，實際 status=${vip.res.status}`);
        const primarySite = await hostServes(cfg, cfg.primary, M.v1);
        t.assert(primarySite.ok, `主機 :${cfg.sitePort} 應回應 ${M.v1}，實際 status=${primarySite.res.status}`);
        const vipLogin = await httpProbe(cfg.vip, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 6000 });
        t.assert(
          vipLogin.connected && vipLogin.status >= 200 && vipLogin.status < 400,
          `VIP:${cfg.mgmtPort} 應開到主機管理頁，實際 ${vipLogin.error || vipLogin.status}`,
        );
        return 'VIP:80 與主機 :80 回應主機設定，VIP:12300 開到主機';
      });

      await t.check(
        'enabled.initial-sync-observable',
        async () => {
        // 站台設定同步：備機的 :80 已換成主機的設定（預設站台 v1 + pending.test）
        const directB = await hostServes(cfg, cfg.standby, M.v1);
        t.assert(
          directB.ok,
          `備機 :80 應已同步主機預設站台 ${M.v1}，實際 status=${directB.res.status} body=${directB.res.body?.slice(0, 160)}`,
        );
        await waitHostServes(t, cfg, cfg.standby, M.pending, {
          path: '/',
          headers: { Host: 'pending.test' },
          timeoutMs: 15000,
        });
        const vipPending = await httpProbe(cfg.vip, cfg.sitePort, {
          path: '/',
          headers: { Host: 'pending.test' },
        });
        t.assert(
          vipPending.connected && vipPending.body.includes(M.pending),
          `VIP:${cfg.sitePort} Host pending.test 應回應 ${M.pending}`,
        );
        return '備機 :80 已是主機設定（v1＋pending.test），VIP:80 也回應相同設定';
        },
        { needs: ['E-1010'] },
      );

      await t.check(
        'enabled.management-port-closed',
        async () => {
        await expectMgmtClosed(t, cfg, cfg.standby, '備機');
        await expectMgmtClosed(t, cfg, cfg.standby, '備機（偽造 X-Forwarded-For）', {
          headers: { 'X-Forwarded-For': cfg.primary },
        });
        await expectMgmtOpen(t, cfg, cfg.primary, '主機直連');
        const tcp = await tcpProbe(cfg.standby, cfg.mgmtPort, 3000);
        t.assert(!tcp.connected, `TCP 直接連備機管理埠應連不上：${tcp.error}`);
        const ka = await inspectContainer(cfg, cfg.standby, cfg.containers.keepalived);
        t.assert(ka.ok && ka.status === 'running' && ka.health === 'healthy', `備機 keepalived 應健康：${JSON.stringify(ka)}`);
        const app = await inspectContainer(cfg, cfg.standby, cfg.containers.app);
        t.assert(app.ok && app.status === 'running' && app.health === 'healthy', `備機容器應健康：${JSON.stringify(app)}`);
        return '備機 12300 從 Mac 連不上（含偽造 XFF），主機 12300 正常，備機容器健康';
        },
        { needs: ['E-1018'] },
      );

      await t.check(
        'enabled.management-port-master-only',
        async () => {
          // 主機 IP 可以連到備機 12300（兩台之間的端點），但一般頁面不提供登入頁
          const res = await sshExec(
            cfg,
            cfg.primary,
            `curl -sS -o /dev/null -w '%{http_code}' --max-time 8 http://${cfg.standby}:${cfg.mgmtPort}/adminPage/login`,
          );
          const code = res.out.trim();
          t.assert(
            !(res.code === 0 && /^[23]\d\d$/.test(code)),
            `主機 IP 連備機 /adminPage/login 不應開到頁面，實際 exit=${res.code} http=${code} ${res.err.slice(0, 160)}`,
          );
          return `主機來源連備機一般頁面被擋（exit=${res.code} http=${code || '-'}）`;
        },
        { needs: ['E-1018'] },
      );

      await t.check(
        'enabled.standby-restart-keeps-closed',
        async () => {
        const stop = await docker(cfg, cfg.standby, ['restart', '-t', '10', cfg.containers.app], { timeoutMs: 120000 });
        t.assert(stop.code === 0, `重啟備機容器失敗：${stop.combined.slice(0, 200)}`);
        const wait = await t.waitFor(
          '備機容器重啟後健康',
          async () => {
            const info = await inspectContainer(cfg, cfg.standby, cfg.containers.app);
            return info.ok && info.status === 'running' && info.health === 'healthy' ? info : null;
          },
          { timeoutMs: 90000, intervalMs: 2000 },
        );
        await expectMgmtClosed(t, cfg, cfg.standby, '重啟後的備機');
        const served = await waitHostServes(t, cfg, cfg.standby, M.v1, { timeoutMs: 20000 });
        const obj = await statusOf(primary);
        t.assert(obj.enabled === true && obj.phase === 'enabled', `重啟備機後主機狀態異常：${obj.phase}/${obj.enabled}`);
        return `重啟後仍關閉、:80 仍服務 ${M.v1}`;
        },
        { needs: ['E-1010', 'E-1018'] },
      );
    },
  },

  {
    id: 'apply-sync-failover-heartbeat',
    title: '套用後自動同步、VIP 切換與搬回（需 E-1010 的初始與自動同步）',
    needs: ['E-1004', 'E-1010'],
    async run(ctx) {
      const { t, cfg, primary, standby } = ctx;
      await ensurePairEnabled(t, ctx);

      await t.check(
        'sync.apply-auto-sync',
        async () => {
        await primary.addServer({
          listen: '80',
          serverName: M.rpHost,
          def: 0,
          locationJson: [{ path: '/', type: 0, value: `http://${cfg.primary}:${cfg.mgmtPort}`, enable: 1 }],
          descr: 'E-1003 反向代理同步測試',
        });
        await primary.applyConfig();
        const proxied = await httpProbe(cfg.primary, cfg.sitePort, {
          path: '/adminPage/login',
          headers: { Host: M.rpHost },
          timeoutMs: 8000,
        });
        // 主機 :80 的 rp.test 走反向代理；只需確認有經代理拿到應用回應（200/302 都可）
        t.assert(
          proxied.connected && [200, 301, 302].includes(proxied.status),
          `主機反向代理 ${M.rpHost} 應有回應，實際 ${proxied.error || proxied.status}`,
        );
        const wait = await t.waitFor(
          '主機 sync.state 回到 same',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.state === 'same' ? obj : null;
          },
          { timeoutMs: 90000, intervalMs: 1000 },
        );
        const standbyProxied = await t.waitFor(
          '備機 :80 Host rp.test 自動同步並回應',
          async () => {
            const res = await httpProbe(cfg.standby, cfg.sitePort, {
              path: '/adminPage/login',
              headers: { Host: M.rpHost },
              timeoutMs: 5000,
            });
            return res.connected && [200, 301, 302].includes(res.status) ? res : null;
          },
          { timeoutMs: 60000, intervalMs: 1500 },
        );
        t.log(
          `套用後 sync.state 於 ${wait.elapsedMs}ms 回到 same；備機 rp.test 於 ${standbyProxied.elapsedMs}ms 後回應 ${standbyProxied.value.status}`,
        );
        t.assert(
          wait.value.configSame === 'same',
          `configSame 應 same，實際 ${wait.value.configSame}`,
        );
        return `主機套用後自動同步到備機（${standbyProxied.elapsedMs}ms 內備機可回應 rp.test）`;
        },
        { needs: ['E-1010'] },
      );

      await t.check('failover.stop-primary-nginx', async () => {
        const beforeVip = await vipPresent(cfg, cfg.primary);
        t.assert(beforeVip.ok && beforeVip.present, '切換前 VIP 應在主機');
        const t0 = Date.now();
        const stop = await dockerExec(cfg, cfg.primary, cfg.containers.app, [
          'nginx', '-c', '/home/nginxWebUI/nginx.conf', '-s', 'stop',
        ]);
        t.assert(stop.code === 0, `停主機 nginx 失敗：${stop.combined.slice(0, 200)}`);
        const moved = await waitVipOwner(t, cfg, cfg.standby, cfg.primary, cfg.timeouts.failoverMs);
        const elapsed = Date.now() - t0;
        t.assert(elapsed <= 30000, `停主機 Nginx 後 ${elapsed}ms 才切到備機（規格：30 秒內）`);
        await waitVipServes(t, cfg, M.v1, 10000);
        t.log(`停 nginx 後 VIP 於 ${elapsed}ms 切到備機`);
        return `停主機 nginx → ${elapsed}ms 內 VIP 到備機，VIP:80 仍回應 ${M.v1}`;
      });

      await t.check('failover.failback-after-primary-nginx-start', async () => {
        const t0 = Date.now();
        const start = await dockerExec(cfg, cfg.primary, cfg.containers.app, [
          'nginx', '-c', '/home/nginxWebUI/nginx.conf',
        ]);
        t.assert(start.code === 0, `啟動主機 nginx 失敗：${start.combined.slice(0, 200)}`);
        const back = await waitVipOwner(t, cfg, cfg.primary, cfg.standby, cfg.timeouts.failoverMs);
        const elapsed = Date.now() - t0;
        await waitVipServes(t, cfg, M.v1, 10000);
        const objWait = await t.waitFor(
          '搬回後主機仍 enabled',
          async () => {
            const obj = await statusOf(primary);
            return obj.enabled === true && obj.phase === 'enabled' ? obj : null;
          },
          { timeoutMs: 20000, intervalMs: 1000 },
        );
        t.log(`恢復主機 nginx 後 ${elapsed}ms 搬回 VIP`);
        return `恢復後 ${elapsed}ms 內 VIP 搬回主機，狀態一致`;
      });

      await t.check('failover.primary-container-down', async () => {
        const t0 = Date.now();
        const stop = await docker(cfg, cfg.primary, ['stop', '-t', '10', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(stop.code === 0, `停主機應用容器失敗：${stop.combined.slice(0, 200)}`);
        const moved = await waitVipOwner(t, cfg, cfg.standby, cfg.primary, cfg.timeouts.failoverMs);
        const elapsed = Date.now() - t0;
        t.assert(elapsed <= 30000, `停主機容器後 ${elapsed}ms 才切到備機（規格：30 秒內）`);
        await waitVipServes(t, cfg, M.v1, 10000);
        t.log(`停主機容器後 VIP 於 ${elapsed}ms 切到備機`);
        return `停主機應用容器 → ${elapsed}ms 內 VIP 移植備機，VIP:80 正常`;
      });

      await t.check(
        'failover.vip-on-standby-management-closed',
        async () => {
          // 主機斷線、VIP 在備機：備機 IP 與 VIP 的 12300 都連不上，網站照常
          await expectMgmtClosed(t, cfg, cfg.standby, 'VIP 在備機時的備機');
          const vipMgmt = await httpProbe(cfg.vip, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 5000 });
          t.assert(!vipMgmt.connected, `VIP 在備機時 VIP:${cfg.mgmtPort} 應連不上，實際 HTTP ${vipMgmt.status}`);
          return 'VIP 在備機時備機與 VIP 的 12300 均關閉';
        },
        { needs: ['E-1018'] },
      );

      await t.check('failover.primary-container-back', async () => {
        const t0 = Date.now();
        const start = await docker(cfg, cfg.primary, ['start', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(start.code === 0, `啟動主機應用容器失敗：${start.combined.slice(0, 200)}`);
        await t.waitFor(
          '主機管理頁恢復',
          async () => {
            const p = await httpProbe(cfg.primary, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 3000 });
            return p.connected && p.status < 400 ? p : null;
          },
          { timeoutMs: 90000, intervalMs: 1500 },
        );
        await primary.relogin();
        const back = await waitVipOwner(t, cfg, cfg.primary, cfg.standby, 45000);
        const elapsed = Date.now() - t0;
        await waitVipServes(t, cfg, M.v1, 10000);
        const objWait = await t.waitFor(
          '啟動主機後 enabled',
          async () => {
            const obj = await statusOf(primary);
            return obj.phase === 'enabled' && obj.enabled === true ? obj : null;
          },
          { timeoutMs: 30000, intervalMs: 1500 },
        );
        t.log(`啟動主機容器後 ${elapsed}ms 搬回 VIP`);
        return `主機容器恢復後 ${elapsed}ms 內 VIP 搬回、狀態 enabled`;
      });
    },
  },

  {
    id: 'heartbeat-and-status',
    title: '心跳中斷與恢復、nodes／vipAt 狀態（待 E-1018）',
    needs: ['E-1004', 'E-1018'],
    async run(ctx) {
      const { t, cfg, primary } = ctx;
      await ensurePairEnabled(t, ctx);

      await t.check(
        'heartbeat.down-and-up',
        async () => {
        const stop = await docker(cfg, cfg.standby, ['stop', '-t', '10', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(stop.code === 0, `停備機應用容器失敗：${stop.combined.slice(0, 200)}`);
        const downWait = await t.waitFor(
          '主機偵測心跳中斷（connected=false、ms=null）',
          async () => {
            const obj = await statusOf(primary);
            return obj.heartbeat?.connected === false && obj.heartbeat?.ms === null ? obj : null;
          },
          { timeoutMs: 40000, intervalMs: 1000 },
        );
        const first = downWait.value;
        t.assert(
          typeof first.heartbeat.downSeconds === 'number' && first.heartbeat.downSeconds >= 0,
          `downSeconds 應為數字：${JSON.stringify(first.heartbeat)}`,
        );
        t.assert(first.peer?.reachable === false, `heartbeat 中斷時 peer.reachable 應 false：${JSON.stringify(first.peer)}`);
        const peerNode = findNode(first, cfg.standby, { local: false });
        t.assert(peerNode, `中斷時 nodes 應仍有備機節點：${JSON.stringify(first.nodes)}`);
        t.assert(peerNode.reachable === false, `中斷時備機節點 reachable 應 false：${JSON.stringify(peerNode)}`);
        for (const key of ['nginx', 'keepalived', 'vipHere']) {
          t.assert(
            !up(peerNode[key]),
            `失聯節點不得沿用舊的 ${key}=true：${JSON.stringify(peerNode)}`,
          );
        }
        t.assert(Boolean(peerNode.updatedAt), `失聯節點應有 updatedAt：${JSON.stringify(peerNode)}`);
        await sleep(6000);
        const later = await statusOf(primary);
        t.assert(later.heartbeat?.connected === false, '等待後心跳應仍中斷');
        t.assert(
          typeof later.heartbeat?.downSeconds === 'number' &&
            later.heartbeat.downSeconds > first.heartbeat.downSeconds,
          `downSeconds 應持續增加：${first.heartbeat.downSeconds} → ${later.heartbeat?.downSeconds}`,
        );
        t.assert(later.vipAt === 'primary', `心跳中斷不應搬 VIP，vipAt=${later.vipAt}`);

        const start = await docker(cfg, cfg.standby, ['start', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(start.code === 0, `啟動備機應用容器失敗：${start.combined.slice(0, 200)}`);
        const upWait = await t.waitFor(
          '備機恢復後心跳回到 connected=true',
          async () => {
            const obj = await statusOf(primary);
            return obj.heartbeat?.connected === true ? obj : null;
          },
          { timeoutMs: 90000, intervalMs: 1500 },
        );
        const up = upWait.value;
        t.assert(typeof up.heartbeat?.ms === 'number', `恢復後 heartbeat.ms 應為數字：${JSON.stringify(up.heartbeat)}`);
        t.assert(up.peer?.reachable === true, `恢復後 peer.reachable 應 true：${JSON.stringify(up.peer)}`);
        const backNode = findNode(up, cfg.standby, { local: false });
        t.assert(backNode?.reachable === true && up(backNode?.nginx) && up(backNode?.keepalived), `恢復後節點資訊異常：${JSON.stringify(backNode)}`);
        t.assert(up.enabled === true && up.phase === 'enabled', '恢復後應仍 enabled');
        t.log(`心跳中斷 downSeconds ${first.heartbeat.downSeconds}→${later.heartbeat.downSeconds}；恢復 ${upWait.elapsedMs}ms`);
        return `心跳中斷/恢復正常，downSeconds 持續增加，恢復後 ${up.heartbeat.ms}ms`;
        },
        { needs: ['E-1018'] },
      );

      await t.check(
        'heartbeat.sync-after-recover',
        async () => {
          const wait = await t.waitFor(
            '備機恢復後 sync.state 回到 same',
            async () => {
              const obj = await statusOf(primary);
              return obj.sync?.state === 'same' && obj.sync?.mailPending === false ? obj : null;
            },
            { timeoutMs: 90000, intervalMs: 1500 },
          );
          return `sync.state=same、mailPending=false（${wait.elapsedMs}ms）`;
        },
        { needs: ['E-1010'] },
      );
    },
  },

  {
    id: 'online-password-and-recipient-sync',
    title: '啟用後改密碼、收件人、SMTP 與新增站台自動同步',
    needs: ['E-1004', 'E-1010'],
    async run(ctx) {
      const { t, cfg, primary } = ctx;
      await ensurePairEnabled(t, ctx);

      await t.check('online.change-password-recipient-and-apply', async () => {
        ctx.state.p2 = genPass('admin2');
        ctx.state.mailFrom2 = 'primary2@td.test';
        ctx.state.mailR2 = 'p2-recipient@td.test';
        await primary.changeAdminPassword(cfg.adminUser, ctx.state.p2);
        ctx.state.currentPass = ctx.state.p2;
        await primary.relogin();
        const smtp = {
          ...ctx.state.smtpPrimary,
          from: ctx.state.mailFrom2,
        };
        ctx.state.smtpPrimary = smtp;
        await primary.saveSmtp(smtp);
        await primary.saveRecipients({ mail: ctx.state.mailR2, nginxMonitor: 'false' });
        const readBack = await primary.readRecipients();
        t.assert(
          (readBack.mail || '').trim() === ctx.state.mailR2,
          `主機收件人更新後讀回不符：${JSON.stringify(readBack)}`,
        );
        await primary.addServer({
          listen: '80',
          serverName: 'v2.test',
          def: 0,
          returnValue: markerReturn(M.v2),
          descr: 'E-1003 自動同步第二站台',
        });
        await primary.applyConfig();
        await waitHostServes(t, cfg, cfg.primary, M.v2, {
          path: '/',
          headers: { Host: 'v2.test' },
          timeoutMs: 10000,
        });
        const served = await waitHostServes(t, cfg, cfg.standby, M.v2, {
          path: '/',
          headers: { Host: 'v2.test' },
          timeoutMs: 90000,
        });
        t.log(`v2.test 於 ${served.elapsedMs}ms 後在備機生效`);
        return '密碼、mail_from、收件人已改，v2.test 套用後自動同步到備機';
      });

      await t.check('online.account-and-mail-sync-window', async () => {
        // 帳號與郵件設定的指紋由 haConfigCheck 每 30 秒比對；等一個完整週期再讀狀態
        await sleep(40000);
        const wait = await t.waitFor(
          'sync.state=same 且 mailPending=false',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.state === 'same' && obj.sync?.mailPending === false ? obj : null;
          },
          { timeoutMs: 90000, intervalMs: 2000 },
        );
        t.assert(wait.value.enabled === true && wait.value.phase === 'enabled', '等待同步期間主備狀態不應改變');
        return `等待 40s＋輪詢 ${wait.elapsedMs}ms 後 same、mailPending=false`;
      });
    },
  },

  {
    id: 'pending-apply-blocks-sync',
    title: '主機有未套用修改時 sync 顯示 pendingApply、備機沒有新設定，套用後才同步',
    needs: ['E-1004', 'E-1010'],
    async run(ctx) {
      const { t, cfg, primary, standby } = ctx;
      await ensurePairEnabled(t, ctx);

      await t.check('pending-add-without-apply', async () => {
        await primary.addServer({
          listen: '80',
          serverName: 'v2b.test',
          def: 0,
          returnValue: markerReturn(M.pendingSync),
          descr: 'E-1003 未套用不同步',
        });
        const wait = await t.waitFor(
          '主機 sync.state 進入 pendingApply',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.state === 'pendingApply' ? obj : null;
          },
          { timeoutMs: 30000, intervalMs: 1000 },
        );
        t.assert(
          typeof wait.value.sync.reason === 'string' && wait.value.sync.reason.length > 0,
          `pendingApply 應有原因：${JSON.stringify(wait.value.sync)}`,
        );
        const [pSite, sSite] = await Promise.all([
          hostServes(cfg, cfg.primary, M.pendingSync, { headers: { Host: 'v2b.test' } }),
          hostServes(cfg, cfg.standby, M.pendingSync, { headers: { Host: 'v2b.test' } }),
        ]);
        t.assert(!pSite.ok, '尚未套用時主機 v2b.test 不應生效');
        t.assert(!sSite.ok, '尚未套用時備機 v2b.test 不應被同步');
        return `sync.state=pendingApply（${wait.value.sync.reason.slice(0, 60)}），兩台都尚未套用 v2b.test`;
      });

      await t.check('pending-apply-then-sync', async () => {
        await primary.applyConfig();
        await waitHostServes(t, cfg, cfg.primary, M.pendingSync, {
          path: '/',
          headers: { Host: 'v2b.test' },
          timeoutMs: 15000,
        });
        const wait = await t.waitFor(
          '套用後 sync.state 回到 same',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.state === 'same' ? obj : null;
          },
          { timeoutMs: 90000, intervalMs: 1500 },
        );
        const served = await waitHostServes(t, cfg, cfg.standby, M.pendingSync, {
          path: '/',
          headers: { Host: 'v2b.test' },
          timeoutMs: 60000,
        });
        t.assert(wait.value.enabled === true && wait.value.phase === 'enabled', '同步後主備應仍 enabled');
        return `套用後 sync.state=same，備機 v2b.test 於 ${served.elapsedMs}ms 生效`;
      });
    },
  },

  {
    id: 'offline-retry-sync',
    title: '備機離線時套用與改收件人：主機成功、顯示重試、恢復後自動補上',
    needs: ['E-1004', 'E-1010'],
    async run(ctx) {
      const { t, cfg, primary } = ctx;
      await ensurePairEnabled(t, ctx);

      await t.check('offline.stop-standby-and-observe', async () => {
        const stop = await docker(cfg, cfg.standby, ['stop', '-t', '10', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(stop.code === 0, `停備機應用容器失敗：${stop.combined.slice(0, 200)}`);
        const down = await t.waitFor(
          '主機看到備機失聯（peer.reachable=false）',
          async () => {
            const obj = await statusOf(primary);
            return obj.peer?.reachable === false ? obj : null;
          },
          { timeoutMs: 40000, intervalMs: 1000 },
        );
        t.assert(down.value.peer?.reachable === false, `備機失聯時 peer.reachable 應 false`);
        return `備機容器已停，主機 peer.reachable=false`;
      });

      await t.check('offline.primary-apply-succeeds-and-retries', async () => {
        ctx.state.mailR3 = 'p3-recipient@td.test';
        await primary.addServer({
          listen: '80',
          serverName: 'v3.test',
          def: 0,
          returnValue: markerReturn(M.v3),
          descr: 'E-1003 離線期間新增站台',
        });
        const apply = await primary.applyConfig();
        const local = await hostServes(cfg, cfg.primary, M.v3, { path: '/', headers: { Host: 'v3.test' } });
        t.assert(local.ok, `主機套用 v3.test 失敗：status=${local.res.status} body=${local.res.body?.slice(0, 120)}`);
        await primary.saveRecipients({ mail: ctx.state.mailR3, nginxMonitor: 'false' });
        const mailPending = await t.waitFor(
          '離線期間 mailPending=true',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.mailPending === true ? obj : null;
          },
          { timeoutMs: 60000, intervalMs: 1500 },
        );
        t.log(`離線期間 mailPending=true（${mailPending.elapsedMs}ms 內）`);
        const retry = await t.waitFor(
          '主機 sync.state 進入 retrying 並有原因',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.state === 'retrying' ? obj : null;
          },
          { timeoutMs: 90000, intervalMs: 1500 },
        );
        t.assert(
          typeof retry.value.sync.reason === 'string' && retry.value.sync.reason.length > 0,
          `同步失敗應顯示原因：${JSON.stringify(retry.value.sync)}`,
        );
        t.assert(retry.value.enabled === true && retry.value.phase === 'enabled', '備機離線時主機應仍 enabled');
        const [pv, sv] = await Promise.all([vipPresent(cfg, cfg.primary), vipPresent(cfg, cfg.standby)]);
        t.assert(pv.ok && pv.present && sv.ok && !sv.present, '備機離線時 VIP 應仍在主機');
        const vip = await vipServes(cfg, M.v1);
        t.assert(vip, '備機離線時 VIP:80 仍應由主機服務');
        ctx.state.retrySeen = retry.value.sync;
        return `主機套用成功，sync.state=retrying（原因：${retry.value.sync.reason.slice(0, 80)}）`;
      });

      await t.check('offline.recover-delivers-v3', async () => {
        const start = await docker(cfg, cfg.standby, ['start', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(start.code === 0, `啟動備機應用容器失敗：${start.combined.slice(0, 200)}`);
        const synced = await t.waitFor(
          '備機恢復後 sync.state 回到 same 且 mailPending=false',
          async () => {
            const obj = await statusOf(primary);
            return obj.sync?.state === 'same' && obj.sync?.mailPending === false ? obj : null;
          },
          { timeoutMs: 150000, intervalMs: 2000 },
        );
        t.assert(typeof synced.value.sync.mailPending === 'boolean', `mailPending 應為布林：${JSON.stringify(synced.value.sync)}`);
        const served = await waitHostServes(t, cfg, cfg.standby, M.v3, {
          path: '/',
          headers: { Host: 'v3.test' },
          timeoutMs: 90000,
        });
        const vip = await vipServes(cfg, M.v1);
        t.assert(vip, '恢復期間 VIP:80 應持續由主機服務');
        t.log(
          `離線期間狀態：${JSON.stringify(ctx.state.retrySeen)}；恢復後 v3.test 於 ${served.elapsedMs}ms 生效`,
        );
        return `備機恢復後自動補上 v3.test（${served.elapsedMs}ms）`;
      });

      await t.check(
        'offline.heartbeat-after-recover',
        async () => {
          const wait = await t.waitFor(
            '備機恢復後心跳 connected=true 且 ms 為數字',
            async () => {
              const obj = await statusOf(primary);
              return obj.heartbeat?.connected === true && typeof obj.heartbeat?.ms === 'number' ? obj : null;
            },
            { timeoutMs: 90000, intervalMs: 1500 },
          );
          return `心跳 ${wait.value.heartbeat.ms}ms`;
        },
        { needs: ['E-1018'] },
      );
    },
  },

  {
    id: 'disable-both-and-verify',
    title: '取消主備（兩台都在）：雙方解除、VIP 消失、管理埠恢復、同步結果落地確認',
    needs: ['E-1004'],
    async run(ctx) {
      const { t, cfg, primary } = ctx;
      await ensurePairEnabled(t, ctx);

      await t.check('disable.both-reachable', async () => {
        const res = await primary.disableHa();
        const body = expectHaOk(res, 'disable（兩台都在）');
        t.assert(body.obj?.partial === false, `雙方解除時 partial 應 false，實際 ${JSON.stringify(body.obj)}`);
        t.assert(
          body.obj?.reason === undefined || body.obj?.reason === null,
          `partial=false 時不應帶 reason：${JSON.stringify(body.obj)}`,
        );
        const aWait = await waitDisabled(t, primary, 60000);
        ctx.state.disableStatus = aWait.value;
        const bWait = await t.waitFor(
          '備機也回到未啟用',
          async () => {
            const probe = await httpProbe(cfg.standby, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 3000 });
            if (!probe.connected) return null;
            return true;
          },
          { timeoutMs: 30000, intervalMs: 1000 },
        );
        for (const [label, host] of [['主機', cfg.primary], ['備機', cfg.standby]]) {
          const vip = await vipPresent(cfg, host);
          t.assert(!vip.present, `取消後 ${label} ${host} 不應持有 VIP`);
          await expectMgmtOpen(t, cfg, host, `取消後的${label}`);
        }
        const vip80 = await tcpProbe(cfg.vip, cfg.sitePort, 3000);
        t.assert(!vip80.connected, `取消後 VIP:${cfg.sitePort} 應連不上（${vip80.error}）`);
        const vip12300 = await httpProbe(cfg.vip, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 4000 });
        t.assert(!vip12300.connected, `取消後 VIP:${cfg.mgmtPort} 應連不上`);
        return `partial=false、兩台 VIP 移除且 12300 恢復開放`;
      });

      await t.check('disable.standby-status-off', async () => {
        const fresh = await loginKnown(cfg, cfg.standby, `備機(新session-${cfg.standby})`, ctx);
        const obj = await statusOf(fresh);
        t.assert(obj.superAdmin === true, '備機重新登入應為超管');
        t.assert(obj.phase === 'off' && obj.enabled === false, `備機應已未啟用：${obj.phase}/${obj.enabled}`);
        t.assert(obj.request === null || obj.request === undefined, `備機取消後不應殘留 request：${JSON.stringify(obj.request)}`);
        return '備機 phase=off、enabled=false、可重新登入';
      });

      await t.check(
        'disable.last-result-disabled',
        async () => {
          const obj = await statusOf(primary);
          const last = obj.lastResult;
          t.assert(last?.type === 'disabled', `主機 lastResult.type 應 disabled：${JSON.stringify(last)}`);
          t.assert(last?.cause === null || last?.cause === undefined, `lastResult.cause 應 null：${JSON.stringify(last)}`);
          t.assert(last?.reason === null || last?.reason === undefined, `lastResult.reason 應 null：${JSON.stringify(last)}`);
          t.assert(last?.standbyWritten === false, `lastResult.standbyWritten 應 false：${JSON.stringify(last)}`);
          t.assert(obj.request === null || obj.request === undefined, `主機取消後不應殘留 request：${JSON.stringify(obj.request)}`);
          return 'lastResult=disabled、cause/reason=null、standbyWritten=false（重新讀 status 仍相同）';
        },
        { needs: ['E-1018'] },
      );

      await t.check(
        'disable.standby-account-sync-verified',
        async () => {
        const fresh = new NodeClient(cfg, cfg.standby, { label: `備機(新session-${cfg.standby})` });
        await fresh.login(cfg.adminUser, ctx.state.p2);
        const obj = await fresh.statusObj();
        t.assert(obj.superAdmin === true, '備機用主機最後密碼 P2 登入應為超管');
        t.assert(obj.phase === 'off' && obj.enabled === false, `備機應已未啟用：${obj.phase}/${obj.enabled}`);
        for (const [label, pass] of [
          ['舊密碼 P1', ctx.state.p1],
          ['更舊密碼 P0', ctx.state.p0],
        ]) {
          const attempt = new NodeClient(cfg, cfg.standby, { label: `${cfg.standby}(${label})` });
          let failed = false;
          try {
            await attempt.login(cfg.adminUser, pass);
          } catch {
            failed = true;
          }
          t.assert(failed, `備機應拒絕${label}，但登入成功`);
        }
        const limited = new NodeClient(cfg, cfg.standby, { label: `${cfg.standby}(limited)` });
        await limited.login(cfg.limitedUser, ctx.state.limitedPass);
        const limObj = await limited.statusObj();
        t.assert(limObj.superAdmin === false, '備機同步後的受限帳號應存在且非超管');
        return '備機登入密碼同步為 P2、舊密碼被拒、tdlim 受限帳號已同步';
        },
        { needs: ['E-1010'] },
      );

      await t.check(
        'disable.smtp-and-config-sync-verified',
        async () => {
        const freshStandby = new NodeClient(cfg, cfg.standby, { label: `${cfg.standby}(verify)` });
        await freshStandby.login(cfg.adminUser, ctx.state.p2);
        const smtp = await expectSmtpSynced(t, primary, freshStandby, {
          mail: ctx.state.mailR3,
          mailFrom: ctx.state.mailFrom2,
        });
        const defaultSite = await hostServes(cfg, cfg.standby, M.v1);
        t.assert(defaultSite.ok, `備機預設站台不是 ${M.v1}`);
        for (const [hostHeader, marker, label] of [
          ['pending.test', M.pending, 'pending.test'],
          ['v2.test', M.v2, 'v2.test'],
          ['v3.test', M.v3, 'v3.test'],
        ]) {
          const served = await hostServes(cfg, cfg.standby, marker, { headers: { Host: hostHeader } });
          t.assert(served.ok, `備機 ${label} 站台應回應 ${marker}，實際 status=${served.res.status}`);
        }
        const proxied = await httpProbe(cfg.standby, cfg.sitePort, {
          path: '/adminPage/login',
          headers: { Host: M.rpHost },
          timeoutMs: 8000,
        });
        t.assert(
          proxied.connected && [200, 301, 302].includes(proxied.status),
          `備機反向代理 ${M.rpHost} 應仍可用，實際 ${proxied.error || proxied.status}`,
        );
        return `備機收件人=${smtp.mail}、mail_from=${smtp.mail_from}，v1/pending/v2/v3/rp.test 均在`;
        },
        { needs: ['E-1010'] },
      );
    },
  },

  {
    id: 'reenable-after-disable',
    title: '停用後再啟用：重新建立主備、VIP 回到主機、設定與站台保留',
    needs: ['E-1004'],
    async run(ctx) {
      const { t, cfg, primary } = ctx;
      const form = { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip };

      await t.check('reenable.baseline-disabled', async () => {
        await primary.relogin();
        let obj = await statusOf(primary);
        if (!(obj.phase === 'off' && obj.enabled === false)) {
          // 只跑本情境或前面情境被略過時，先把目前配對正常停用
          await primary.disableHa();
          await waitDisabled(t, primary, 60000);
          obj = await statusOf(primary);
        }
        t.assert(obj.phase === 'off' && obj.enabled === false, `再啟用前主機應 off，實際 ${obj.phase}/${obj.enabled}`);
        await waitMgmtOpen(t, cfg, cfg.standby, '再啟用前的備機', 20000);
        const standby = await loginKnown(cfg, cfg.standby, `${cfg.standby}(reenable)`, ctx);
        const b = await statusOf(standby);
        t.assert(b.phase === 'off' && b.enabled === false, `再啟用前備機應 off，實際 ${b.phase}/${b.enabled}`);
        ctx.state.standbyReenable = standby;
        return '兩台 phase=off，備機管理埠可登入';
      });

      await t.check('reenable.request-confirm-enabled', async () => {
        const res = await primary.requestHa(form);
        const body = expectHaOk(res, '再啟用 request');
        t.assert(body.obj?.phase === 'pending', `再啟用 request 後主機應 pending，實際 ${body.obj?.phase}`);
        const confirm = await ctx.state.standbyReenable.confirmHa(form);
        const confirmBody = expectHaOk(confirm, '再啟用 confirm');
        t.assert(
          ['confirmed', 'enabling', 'enabled'].includes(confirmBody.obj?.phase),
          `再啟用 confirm 後 phase 應 confirmed/enabling/enabled，實際 ${confirmBody.obj?.phase}`,
        );
        const wait = await waitEnabled(t, primary, cfg.timeouts.enableMs);
        await waitVipOwner(t, cfg, cfg.primary, cfg.standby, 20000);
        await waitVipServes(t, cfg, M.v1, 15000);
        t.assert(wait.value.enabled === true, `再啟用後 enabled 應 true：${wait.value.enabled}`);
        return `再啟用完成（${wait.elapsedMs}ms 內 enabled），VIP 回到主機且 VIP:${cfg.sitePort} 回應 ${M.v1}`;
      });

      await t.check(
        'reenable.last-result-cleared',
        async () => {
          const obj = await statusOf(primary);
          t.assert(
            obj.lastResult === null || obj.lastResult === undefined,
            `成功送出再啟用 request 後 lastResult 應清空，實際 ${JSON.stringify(obj.lastResult)}`,
          );
          t.assert(obj.phase === 'enabled' && obj.enabled === true, `再啟用後狀態應 enabled：${obj.phase}/${obj.enabled}`);
          return 'lastResult 已清空、狀態 enabled';
        },
        { needs: ['E-1018'] },
      );

      await t.check(
        'reenable.mgmt-and-site',
        async () => {
          await expectMgmtClosed(t, cfg, cfg.standby, '再啟用後的備機');
          await expectMgmtOpen(t, cfg, cfg.primary, '再啟用後的主機');
          const vipLogin = await httpProbe(cfg.vip, cfg.mgmtPort, { path: '/adminPage/login', timeoutMs: 6000 });
          t.assert(
            vipLogin.connected && vipLogin.status >= 200 && vipLogin.status < 400,
            `再啟用後 VIP:${cfg.mgmtPort} 應開到主機，實際 ${vipLogin.error || vipLogin.status}`,
          );
          const primarySite = await hostServes(cfg, cfg.primary, M.v1);
          const standbySite = await hostServes(cfg, cfg.standby, M.v1);
          t.assert(primarySite.ok, `再啟用後主機 :80 應回應 ${M.v1}，實際 status=${primarySite.res.status}`);
          t.assert(standbySite.ok, `再啟用後備機 :80 應仍回應 ${M.v1}，實際 status=${standbySite.res.status}`);
          return '備機 12300 關閉、VIP:12300 開到主機、兩台站台設定保留';
        },
        { needs: ['E-1010', 'E-1018'] },
      );
    },
  },

  {
    id: 'disable-standby-unreachable-and-startup-release',
    title: '取消主備（備機離線）與主機損壞時在備機用啟動參數解除',
    needs: ['E-1004', 'E-1018'],
    async run(ctx) {
      const { t, cfg, primary } = ctx;
      const form = { primaryIp: cfg.primary, standbyIp: cfg.standby, vip: cfg.vip };

      await t.check('partial.ensure-pair', async () => {
        const obj = await ensurePairEnabled(t, ctx);
        t.assert(obj.phase === 'enabled' && obj.enabled === true, `執行前主備應已啟用：${obj.phase}/${obj.enabled}`);
        await waitVipServes(t, cfg, M.v1, 15000);
        return '主備已啟用，VIP 在 primary';
      });

      await t.check('partial.stop-standby-and-disable', async () => {
        const stopKa = await docker(cfg, cfg.standby, ['stop', '-t', '10', cfg.containers.keepalived], { timeoutMs: 60000 });
        t.assert(stopKa.code === 0, `停備機 keepalived 失敗：${stopKa.combined.slice(0, 200)}`);
        const stopApp = await docker(cfg, cfg.standby, ['stop', '-t', '10', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(stopApp.code === 0, `停備機應用容器失敗：${stopApp.combined.slice(0, 200)}`);
        await t.waitFor(
          '主機看到備機失聯',
          async () => {
            const obj = await statusOf(primary);
            return obj.peer?.reachable === false || obj.heartbeat?.connected === false ? obj : null;
          },
          { timeoutMs: 40000, intervalMs: 1000 },
        );
        const t0 = Date.now();
        const res = await primary.disableHa();
        const body = expectHaOk(res, 'disable（備機離線）');
        t.assert(body.obj?.partial === true, `備機離線時 partial 應 true，實際 ${JSON.stringify(body.obj)}`);
        t.assert(
          body.obj?.reason === 'unreachable',
          `備機離線時 reason 應為 unreachable，實際 ${JSON.stringify(body.obj)}`,
        );
        const wait = await waitDisabled(t, primary, 60000);
        const obj = wait.value;
        t.assert(
          obj.lastResult?.type === 'disabledLocal',
          `lastResult.type 應 disabledLocal：${JSON.stringify(obj.lastResult)}`,
        );
        t.assert(
          obj.lastResult?.cause === 'unreachable',
          `lastResult.cause 應 unreachable：${JSON.stringify(obj.lastResult)}`,
        );
        t.assert(
          typeof obj.lastResult?.reason === 'string' && obj.lastResult.reason.length > 0,
          `lastResult.reason 應有文字：${JSON.stringify(obj.lastResult)}`,
        );
        t.assert(
          obj.lastResult?.standbyWritten === true,
          `disabledLocal 時備機可能仍保有主備設定，standbyWritten 應 true：${JSON.stringify(obj.lastResult)}`,
        );
        const vipWait = await t.waitFor(
          '主機放掉 VIP',
          async () => {
            const v = await vipPresent(cfg, cfg.primary);
            return v.ok && !v.present ? true : null;
          },
          { timeoutMs: 15000, intervalMs: 500 },
        );
        await expectMgmtOpen(t, cfg, cfg.primary, '部分取消後的主機');
        const vip80 = await tcpProbe(cfg.vip, cfg.sitePort, 3000);
        t.assert(!vip80.connected, `部分取消後 VIP:${cfg.sitePort} 應連不上（${vip80.error}）`);
        const served = await hostServes(cfg, cfg.primary, M.v1);
        t.assert(served.ok, '主機取消後 :80 應仍可服務原站台');
        const standbyConn = await tcpProbe(cfg.standby, cfg.mgmtPort, 3000);
        t.assert(!standbyConn.connected, '備機已停，管理埠應連不上');
        t.log(`disable（備機離線）耗時 ${Date.now() - t0}ms；VIP 已釋放、lastResult=disabledLocal/unreachable`);
        return `partial=true/unreachable、lastResult=disabledLocal、主機 VIP 移除、備機仍連不上`;
      });

      await t.check('partial.startup-param-releases-standby', async () => {
        const startKa = await docker(cfg, cfg.standby, ['start', cfg.containers.keepalived], { timeoutMs: 60000 });
        t.assert(startKa.code === 0, `啟動備機 keepalived 失敗：${startKa.combined.slice(0, 200)}`);
        const startApp = await docker(cfg, cfg.standby, ['start', cfg.containers.app], { timeoutMs: 60000 });
        t.assert(startApp.code === 0, `啟動備機應用容器失敗：${startApp.combined.slice(0, 200)}`);
        await t.waitFor(
          '備機容器恢復健康',
          async () => {
            const [app, ka] = await Promise.all([
              inspectContainer(cfg, cfg.standby, cfg.containers.app),
              inspectContainer(cfg, cfg.standby, cfg.containers.keepalived),
            ]);
            return app.ok && app.status === 'running' && app.health === 'healthy' && ka.ok && ka.status === 'running' && ka.health === 'healthy'
              ? true
              : null;
          },
          { timeoutMs: 90000, intervalMs: 2000 },
        );
        t.log('備機容器已恢復，準備用啟動參數解除（--project.haRelease=true）');
        const release = await sshExec(
          cfg,
          cfg.standby,
          `docker exec ${cfg.containers.app} sh -c 'cd /home && java -jar nginxWebUI.jar $BOOT_OPTIONS --project.haRelease=true'`,
          { timeoutMs: 180000 },
        );
        t.assert(
          release.code === 0,
          `備機啟動參數解除失敗（exit ${release.code}）：${release.combined.slice(0, 800)}`,
        );
        await t.waitFor(
          '啟動參數解除後備機放掉 VIP',
          async () => {
            const v = await vipPresent(cfg, cfg.standby);
            return v.ok && !v.present ? true : null;
          },
          { timeoutMs: 30000, intervalMs: 500 },
        );
        await waitMgmtOpen(t, cfg, cfg.standby, '啟動參數解除後的備機', 30000);
        const freshStandby = await loginKnown(cfg, cfg.standby, `${cfg.standby}(recovered)`, ctx);
        const obj = await freshStandby.statusObj();
        t.assert(obj.phase === 'off' && obj.enabled === false, `啟動參數解除後備機應 off：${obj.phase}/${obj.enabled}`);
        const site = await httpProbe(cfg.standby, cfg.sitePort, { path: '/', timeoutMs: 6000 });
        t.assert(site.connected && site.status === 200, `啟動參數解除後備機 :${cfg.sitePort} 應仍可連並回應 200，實際 ${site.error || site.status}`);
        const vip80 = await tcpProbe(cfg.vip, cfg.sitePort, 3000);
        t.assert(!vip80.connected, '解除後 VIP 應不可連');
        for (const host of [cfg.primary, cfg.standby]) {
          const v = await vipPresent(cfg, host);
          t.assert(!v.present, `最終 ${host} 不應持有 VIP`);
        }
        await expectMgmtOpen(t, cfg, cfg.primary, '最終主機');
        await expectMgmtOpen(t, cfg, cfg.standby, '最終備機');
        t.log(`啟動參數輸出：${release.combined.trim().slice(-300)}`);
        return `--project.haRelease=true exit 0：備機放掉 VIP、12300 恢復開放、可登入且 phase=off、:${cfg.sitePort} 仍服務`;
      });

      await t.check(
        'partial.startup-release-keeps-site',
        async () => {
          const served = await hostServes(cfg, cfg.standby, M.v1);
          t.assert(served.ok, `啟動參數解除後備機 :80 應仍服務 ${M.v1}（設定不變）`);
          return '備機站台設定仍在';
        },
        { needs: ['E-1010'] },
      );
    },
  },
];
