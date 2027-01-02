const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const compose = fs.readFileSync(path.join(root, 'docker/docker-compose.yml'), 'utf8');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');

// 依縮排取出某個鍵底下的內容，註解行不算
function block(text, key, indent) {
  const lines = text.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
  const pad = ' '.repeat(indent);
  const start = lines.findIndex((line) => line.startsWith(`${pad}${key}:`));
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && !line.startsWith(`${pad} `));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

const allServices = block(compose, 'services', 0);
const names = [...allServices.matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
const service = (name) => block(allServices, name, 2) || '';
const servicesWith = (text) => names.filter((name) => service(name).includes(text));
const list = (text) => JSON.parse(text.match(/\[.*\]/)[0]);

test('only upgrader mounts docker.sock and it has no ports', () => {
  assert.deepEqual(servicesWith('docker.sock'), ['upgrader']);
  assert.match(service('upgrader'), /^ {6}- \/var\/run\/docker\.sock:\/var\/run\/docker\.sock$/m);
  assert.doesNotMatch(service('upgrader'), /^ {4}(ports|expose|network_mode|privileged):/m);
});

test('upgrade volume is shared only with nginxwebui', () => {
  assert.deepEqual(servicesWith('nginxwebui_upgrade:/upgrade'), ['nginxwebui', 'upgrader']);
  assert.deepEqual(servicesWith('nginxwebui_upgrade'), ['nginxwebui', 'upgrader']);
  assert.match(block(compose, 'volumes', 0), /^ {2}nginxwebui_upgrade:\n {4}name: nginxwebui_upgrade$/m);
});

test('backup volume is private', () => {
  assert.deepEqual(servicesWith('nginxwebui_backup'), ['upgrader']);
  assert.match(service('upgrader'), /^ {6}- nginxwebui_backup:\/backup$/m);
  assert.match(block(compose, 'volumes', 0), /^ {2}nginxwebui_backup:\n {4}name: nginxwebui_backup$/m);
});

test('compose revision matches the image label', () => {
  const revision = service('upgrader').match(/^ {6}NWU_COMPOSE_REVISION: "(\d+)"$/m);
  const label = dockerfile.match(/^LABEL com\.elf-express\.nginxwebui\.compose-revision="(\d+)"$/m);
  assert.ok(revision, 'NWU_COMPOSE_REVISION');
  assert.ok(label, 'image label');
  assert.equal(revision[1], label[1]);
});

test('upgrader overrides entrypoint and healthcheck', () => {
  const command = ['java', '-Xmx64m', '-cp', '/home/nginxWebUI.jar', 'com.cym.upgrade.UpgraderMain'];
  const body = service('upgrader');
  assert.deepEqual(list(block(body, 'entrypoint', 4) || '[]'), ['tini', '--', ...command]);
  assert.deepEqual(list(block(body, 'healthcheck', 4) || '[]'), ['CMD', ...command, 'health']);
  assert.match(body, /^ {4}image: ghcr\.io\/elf-express\/nginxwebui:\$\{NGINX_WEBUI_VERSION:-latest\}$/m);
});

test('the image carries the Docker CLI and its Compose plugin', () => {
  assert.match(dockerfile, /^ +docker-cli \\$/m);
  assert.match(dockerfile, /^ +docker-cli-compose \\$/m);
});

test('the release url can be replaced for tests and defaults to the team release', () => {
  assert.deepEqual(servicesWith('NWU_RELEASE_URL'), ['upgrader']);
  assert.match(service('upgrader'), /^ {6}NWU_RELEASE_URL: "\$\{NWU_RELEASE_URL:-\}"$/m);
});

test('nginxwebui carries the install mark', () => {
  assert.deepEqual(servicesWith('project.upgraderInstalled'), ['nginxwebui']);
  assert.match(service('nginxwebui'), /^ {6}project\.upgraderInstalled: "true"$/m);
});

// 覆寫檔漏掉資料卷時，結束的 down -v 會刪到主機上真正的備份
test('crowdsec scripts isolate the upgrader', () => {
  const start = '--profile security up -d nginxwebui postgres crowdsec';
  const expected = {
    'crowdsec-admin-e2e.sh': [start, 'up -d --no-deps nginxwebui'],
    'crowdsec-challenge-e2e.sh': [start],
    'crowdsec-e2e.sh': [start, 'up -d nginxwebui postgres'],
    'crowdsec-guard-e2e.sh': [start],
    'crowdsec-normal-check.sh': [start],
    'crowdsec-waf-events-e2e.sh': [start],
    'crowdsec-waf-tuning-e2e.sh': [start],
  };
  const dir = path.join(root, 'docker/test');
  assert.deepEqual(fs.readdirSync(dir).filter((name) => /^crowdsec-.*(e2e|normal-check)\.sh$/.test(name)).sort(), Object.keys(expected));
  const wrong = [];
  for (const [name, commands] of Object.entries(expected)) {
    const script = fs.readFileSync(path.join(dir, name), 'utf8');
    const ups = [...script.matchAll(/^[^#\n]*\bdc (.*?\bup\b[^>\n]*?) *>/gm)].map((m) => m[1]);
    if (ups.join('\n') !== commands.join('\n')) wrong.push(`${name}: ${ups.join(' | ')}`);
    const volumes = block(script.match(/\/override\.yml" <<EOF\n([\s\S]*?)\nEOF\n/)[1], 'volumes', 0);
    for (const volume of ['upgrade', 'backup']) {
      if (!volumes.includes(`\n  nginxwebui_${volume}:\n    name: \${PROJECT}_${volume}`)) wrong.push(`${name}: nginxwebui_${volume} is not renamed`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('dev overlay uses the local build', () => {
  const dev = block(fs.readFileSync(path.join(root, 'docker/docker-compose.dev.yml'), 'utf8'), 'services', 0);
  const pulls = (name) => (block(dev, name, 2) || '').match(/^ {4}pull_policy: (\S+)$/m)?.[1];
  assert.match(block(dev, 'nginxwebui', 2), /^ {4}build:$/m);
  assert.deepEqual(['nginxwebui', 'upgrader', 'keepalived'].map(pulls), [undefined, 'never', 'never']);
  for (const name of ['upgrader', 'keepalived']) {
    assert.doesNotMatch(block(dev, name, 2), /^ {4}(build|image):/m);
  }
});
