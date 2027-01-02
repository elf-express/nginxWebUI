// E-1004：keepalived 隨 docker compose up -d 啟動待命，不再用 profile ha；CrowdSec 維持選用。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (file, encoding = 'utf8') => fs.readFileSync(path.join(root, file), encoding);

/** docker-compose.yml 裡一個服務的設定行（不含註解與空行）；只在 services 區塊裡找，註解或其他區塊的同名文字不算 */
function serviceLines(name) {
  const lines = read('docker/docker-compose.yml').split(/\r?\n/).filter(line => line.trim() && !/^\s*#/.test(line));
  const block = (from, isInside) => {
    const length = lines.slice(from).findIndex(line => !isInside(line));
    return lines.slice(from, length === -1 ? undefined : from + length);
  };
  const top = lines.findIndex(line => /^services:\s*(?:#.*)?$/.test(line));
  assert.notEqual(top, -1, 'docker-compose.yml has no services');
  const start = block(top + 1, line => line.startsWith(' ')).findIndex(line => new RegExp(`^ {2}${name}:\\s*(?:#.*)?$`).test(line));
  assert.notEqual(start, -1, `docker-compose.yml has no service ${name}`);
  return block(top + 1 + start + 1, line => line.startsWith('    '));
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

/**
 * 行內註解：前面有空白、不在引號裡的 #，所以 $#、${x#y} 不算。
 * 一行裡的引號不成對，或 # 後面還有引號時可能其實在字串裡，就不剝除：寧可多抓，不可漏抓。
 */
const INLINE_COMMENT = /^((?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|[^\s\\'"]|\s(?!#))*)\s#[^'"`]*$/;

/** 腳本的指令行；結尾是反斜線的和下一行接成一行，index 是第一行的位置。不含註解 */
function commandLines(file) {
  const commands = [];
  let open = null;
  for (const [index, raw] of read(file).split(/\r?\n/).entries()) {
    // 註解不會續行，結尾的反斜線不算
    if (!open && /^\s*#/.test(raw)) continue;
    const line = raw.replace(INLINE_COMMENT, '$1');
    const continues = /(?<!\\)(?:\\\\)*\\$/.test(line);
    const part = continues ? line.slice(0, -1) : line;
    if (open) open.text += ` ${part}`;
    else commands.push(open = { index, text: part });
    if (!continues) open = null;
  }
  return commands;
}

/** 只是印出來的固定文字，不是指令 */
const MESSAGE = /^\s*(?:(?:fail|pass)\s+\S+|info|echo)\s+"[^"$`]*"/;
/** dc 是腳本裡包住 docker compose 的函式；直接寫 docker compose 或 docker-compose 的也要抓到 */
const COMPOSE_UP = /(?<![\w-])(?:dc|docker(?:\s+|-)compose)(?=\s)([^|;&>]*?)\sup(?=[\s)]|$)([^|;&>)]*)/g;

/** docker/test/crowdsec-*.sh 裡每一次 compose up：在哪裡、有沒有開 profile security、有沒有 --no-deps、寫了哪些服務名 */
function composeUps() {
  const dir = 'docker/test';
  return fs.readdirSync(path.join(root, dir)).filter(name => /^crowdsec-.*\.sh$/.test(name)).sort()
    .flatMap(name => commandLines(`${dir}/${name}`).flatMap(({ index, text }) => [...text.replace(MESSAGE, '').matchAll(COMPOSE_UP)]
      .map(([, before, after]) => {
        // 單獨的數字是轉向的 2>
        const words = after.trim().split(/\s+/).filter(word => word && !/^\d$/.test(word));
        return {
          at: `${name}:${index + 1}`,
          name,
          security: /--profile[\s=]+["']?security\b/.test(before),
          noDeps: words.includes('--no-deps'),
          services: words.filter(word => !word.startsWith('-')),
        };
      })));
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
  const withoutSecurity = ups.filter(up => !up.security);
  for (const up of withoutSecurity) assert.ok(!up.services.includes('crowdsec'), up.at);
  assert.deepEqual(withoutSecurity.map(({ name, noDeps, services }) => ({ name, noDeps, services })), [
    // 只重建 nginxwebui，其他的已經在跑
    { name: 'crowdsec-admin-e2e.sh', noDeps: true, services: ['nginxwebui'] },
    { name: 'crowdsec-e2e.sh', noDeps: false, services: ['nginxwebui', 'postgres'] },
  ]);
});

test('env example lists keepalived by default', () => {
  const lines = read('docker/.env.example').split(/\r?\n/);
  // 註解裡也有 COMPOSE_PROFILES=…，只認真正的設定行，而且只能有一行
  const settings = lines.flatMap((line, index) => (/^\s*COMPOSE_PROFILES\s*=/.test(line) ? [index] : []));
  assert.deepEqual(settings.map(index => lines[index]), ['COMPOSE_PROFILES=']);
  // 從這一段的標題到設定行，中間插入空行也算同一段
  const above = lines.slice(0, settings[0]);
  const heading = above.findLastIndex(line => line.startsWith('# 要啟用的可選服務'));
  assert.notEqual(heading, -1);
  const comment = above.slice(heading).filter(line => line.startsWith('#'));
  const [defaults] = comment;
  assert.ok(defaults.includes('預設'), defaults);
  const empty = comment.find(line => line.startsWith('# 留空')) ?? '';

  for (const word of ['nginxwebui', 'postgres', 'keepalived', '待命']) assert.ok(defaults.includes(word), defaults);
  assert.ok(empty.includes('keepalived'), empty);
  assert.deepEqual(comment.filter(line => PROFILE_HA.some(pattern => pattern.test(line))), []);
});
