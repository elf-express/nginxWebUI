// E-611: InitConfig scans stored upstream rows on every start and logs the result.
// Only this start's stdout is read (startApp recreates the file), never the cross-run log/ files.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { TEST_DATA_DIR } = require('./helpers');

test.describe('E-611 upstream data scan', () => {
  test('reports clean upstream scan on startup', async () => {
    const stdout = fs.readFileSync(path.join(TEST_DATA_DIR, 'server-stdout.log'), 'utf8');
    expect(stdout).toContain('Upstream data check: 0 invalid row(s)');
    expect(stdout).not.toContain('Invalid upstream data:');
  });
});
