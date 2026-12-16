const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const e2e = path.resolve(__dirname, '../e2e');

test('server E2E credentials are generated at runtime', () => {
  for (const file of fs.readdirSync(e2e).filter(name => /^\d+-spa-server-.*\.spec\.js$/.test(name))) {
    const source = fs.readFileSync(path.join(e2e, file), 'utf8');
    assert.ok(!/\bpass\s*[:=]\s*['"`]/.test(source), file + ' contains a literal password');
  }
});

test('E2E fixtures contain no private keys', () => {
  const dir = path.join(e2e, 'fixtures');
  for (const file of fs.readdirSync(dir, { recursive: true })) {
    const fullPath = path.join(dir, file);
    if (!fs.statSync(fullPath).isFile()) continue;
    const hasKey = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(fs.readFileSync(fullPath, 'latin1'));
    assert.ok(!hasKey, file + ' contains a private key');
  }
});
