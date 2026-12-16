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
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const hasKey = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(fs.readFileSync(fd, 'latin1'));
      assert.ok(!hasKey, path.relative(dir, file) + ' contains a private key');
    } finally {
      fs.closeSync(fd);
    }
  }
});
