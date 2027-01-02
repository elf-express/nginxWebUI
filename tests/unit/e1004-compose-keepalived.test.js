// E-1004：keepalived 隨 docker compose up -d 啟動待命，不再用 profile ha；CrowdSec 維持選用。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (file, encoding = 'utf8') => fs.readFileSync(path.join(root, file), encoding);

/** docker-compose.yml 裡一個服務的設定行（不含註解與空行） */
function serviceLines(name) {
  const lines = read('docker/docker-compose.yml').split(/\r?\n/).filter(line => line.trim() && !/^\s*#/.test(line));
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `docker-compose.yml has no service ${name}`);
  const length = lines.slice(start + 1).findIndex(line => !line.startsWith('    '));
  return lines.slice(start + 1, length === -1 ? undefined : start + 1 + length);
}

const profiles = name => serviceLines(name).filter(line => /^ {4}profiles\s*:/.test(line)).map(line => line.trim());

/** 語系檔是 ISO-8859-1 加 \uXXXX，還原成看得到的文字 */
const decode = text => text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

const PROFILE_HA = [/--profile[ =]["']?ha\b/, /COMPOSE_PROFILES=[^\s`]*\bha\b/, /`ha`/, /\bprofiles?\s*ha\b/i];

test('keepalived starts with the default services', () => {
  assert.ok(serviceLines('keepalived').includes('    network_mode: host'));
  assert.deepEqual(profiles('keepalived'), []);
});

test('crowdsec stays opt-in', () => {
  assert.deepEqual(profiles('crowdsec'), ['profiles: ["security"]']);
});

test('no product text mentions profile ha', () => {
  const texts = {
    'README.md': read('README.md'),
    'README_TW.md': read('README_TW.md'),
  };
  for (const name of ['messages.properties', 'messages_zh_TW.properties', 'messages_en_US.properties']) {
    texts[name] = decode(read(`src/main/resources/${name}`, 'latin1'));
  }
  const found = Object.entries(texts).flatMap(([file, text]) => text.split(/\r?\n/)
    .map((line, index) => ({ line, at: `${file}:${index + 1}` }))
    .filter(({ line }) => PROFILE_HA.some(pattern => pattern.test(line)))
    .map(({ at }) => at));

  assert.deepEqual(found, []);
});

/** docker/test/crowdsec-*.sh 裡每一次 dc … up -d：在哪裡、有沒有開 profile security、寫了哪些服務名 */
function composeUps() {
  const dir = 'docker/test';
  return fs.readdirSync(path.join(root, dir)).filter(name => /^crowdsec-.*\.sh$/.test(name)).sort()
    .flatMap(name => read(`${dir}/${name}`).split(/\r?\n/).flatMap((line, index) => {
      const match = /^(?!\s*#).*\bdc\b([^|;&>]*)\sup\s([^|;&>]*)/.exec(line);
      if (!match) return [];
      return [{
        at: `${name}:${index + 1}`,
        name,
        security: match[1].includes('--profile security'),
        services: match[2].trim().split(/\s+/).filter(word => word && !word.startsWith('-')),
      }];
    }));
}

test('crowdsec scripts name their services', () => {
  const ups = composeUps();
  const withSecurity = ups.filter(up => up.security);

  assert.deepEqual(withSecurity.map(up => up.name), ['admin-e2e', 'challenge-e2e', 'e2e', 'guard-e2e', 'normal-check',
    'waf-events-e2e', 'waf-tuning-e2e'].map(name => `crowdsec-${name}.sh`));
  // 沒寫服務名會連待命的 keepalived 一起起，它用主機網路，容器名也沒有隔離
  assert.deepEqual(ups.filter(up => !up.services.length || up.services.includes('keepalived')).map(up => up.at), []);
  for (const up of withSecurity) assert.deepEqual(up.services, ['nginxwebui', 'postgres', 'crowdsec'], up.at);
  // crowdsec-e2e.sh 第 6 項驗的是沒有 crowdsec 的情形
  for (const up of ups.filter(item => !item.security)) assert.ok(!up.services.includes('crowdsec'), up.at);
});

test('env example lists keepalived by default', () => {
  const lines = read('docker/.env.example').split(/\r?\n/);
  const setting = lines.indexOf('COMPOSE_PROFILES=');
  assert.notEqual(setting, -1);
  const comment = lines.slice(lines.lastIndexOf('', setting) + 1, setting);
  const defaults = comment.find(line => line.includes('預設')) ?? '';
  const empty = comment.find(line => line.startsWith('# 留空')) ?? '';

  for (const word of ['nginxwebui', 'postgres', 'keepalived', '待命']) assert.ok(defaults.includes(word), defaults);
  assert.ok(empty.includes('keepalived'), empty);
  assert.deepEqual(comment.filter(line => PROFILE_HA.some(pattern => pattern.test(line))), []);
});
