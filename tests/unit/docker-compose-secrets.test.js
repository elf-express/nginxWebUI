const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dockerDir = path.resolve(__dirname, '../../docker');
const compose = fs.readFileSync(path.join(dockerDir, 'docker-compose.yml'), 'utf8');
const envExample = fs.readFileSync(path.join(dockerDir, '.env.example'), 'utf8');

test('docker-compose.yml 不寫死 PostgreSQL 密碼', () => {
  assert.doesNotMatch(compose, /nginxwebui123/);
});

test('nginxwebui 與 postgres 都從必填的 POSTGRES_PASSWORD 取密碼', () => {
  assert.match(compose, /--spring\.datasource\.password=\$\{POSTGRES_PASSWORD:\?[^}]+\}/);
  assert.match(compose, /- POSTGRES_PASSWORD=\$\{POSTGRES_PASSWORD:\?[^}]+\}/);
});

test('.env.example 列出 POSTGRES_PASSWORD 且預設留空', () => {
  assert.match(envExample, /^POSTGRES_PASSWORD=$/m);
});

test('docker/test 的 E2E 腳本都在 env 檔帶入 POSTGRES_PASSWORD', () => {
  const testDir = path.join(dockerDir, 'test');
  const scripts = fs.readdirSync(testDir)
    .filter((name) => name.endsWith('-e2e.sh'))
    .filter((name) => fs.readFileSync(path.join(testDir, name), 'utf8').includes('docker-compose.yml'));
  assert.ok(scripts.length > 0);
  for (const name of scripts) {
    const body = fs.readFileSync(path.join(testDir, name), 'utf8');
    assert.match(body, /^POSTGRES_PASSWORD=\$PG_PASS$/m, name);
  }
});
