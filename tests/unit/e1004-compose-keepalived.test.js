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
