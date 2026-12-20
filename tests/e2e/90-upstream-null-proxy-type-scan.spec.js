// E-615: a legacy upstream row whose proxy_type is NULL must stay NULL across restarts,
// and the E-611 startup scan must list it every time.
//
// This spec starts its own server (port 18085, own SQLite under test-data/), like 35-mcp:
//   1) start once on an empty home so the tables exist, then stop;
//   2) write the same legacy data set as the item 223 trial run (and UpstreamProxyTypeNullScanTest)
//      straight into SQLite;
//   3) start twice more and check each start's stdout and the stored u4.proxy_type.
// Before E-615 the startup @InitValue backfill rewrote u4.proxy_type to '0', so the scan reported 6 rows.
const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH } = require('./helpers');

const PORT = 18085;
const BASE = `http://localhost:${PORT}`;
// Under the gitignored test-data/; helpers.cleanTestData() never touches this sub-directory.
const DATA_DIR = path.join(__dirname, 'test-data', 'upstream-null-scan').replace(/\\/g, '/');
const DB_FILE = path.join(DATA_DIR, 'sqlite.db');
const TAIL = '; edit it on the Upstream page';

const EXPECTED_WARNINGS = [
  'Invalid upstream data: upstream null (id=u2) field name' + TAIL,
  'Invalid upstream data: upstream "old" (id=u4) field proxyType' + TAIL,
  'Invalid upstream data: upstream "x" (id=u5) field proxyType' + TAIL,
  'Invalid upstream data: upstream "blk" (id=b1) field rawContent' + TAIL,
  'Invalid upstream data: upstream "api" server null:80 (id=s3) field server' + TAIL,
  'Invalid upstream data: upstream (missing) server "10.0.0.1":70000 (id=s4) field port' + TAIL,
  'Invalid upstream data: upstream null server "10.0.0.1":80 (id=s5) field status' + TAIL,
].sort();

function javaBin() {
  // PATH may hold Java 8; prefer JAVA_HOME (same as helpers.js / 35-mcp).
  return process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
}

function waitForHttp(timeoutMs) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`server on ${PORT} not ready within ${timeoutMs}ms`));
      }
      const req = http.get(BASE, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => setTimeout(check, 1000));
    };
    setTimeout(check, 2000);
  });
}

async function stop(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/F', '/PID', String(proc.pid), '/T'], { stdio: 'ignore' });
    } catch (e) {
      // already gone
    }
  } else {
    proc.kill('SIGTERM');
  }
  // The next start opens the same sqlite.db, so wait for this JVM to let go of it.
  await Promise.race([exited, new Promise((r) => setTimeout(r, 30000))]);
  if (proc.exitCode === null && proc.signalCode === null && process.platform !== 'win32') {
    proc.kill('SIGKILL');
    await exited;
  }
}

/** One full start: returns this start's stdout once the scan summary is out and HTTP answers. */
async function startOnce() {
  let out = '';
  const proc = spawn(javaBin(), [
    '-jar',
    '-Dfile.encoding=UTF-8',
    JAR_PATH,
    `--server.port=${PORT}`,
    `--project.home=${DATA_DIR}/`,
    '--project.skipSeedFetch=true',
    '--project.skipGeoipFetch=true',
    '--project.skipAsnMetaSync=true',
    // the shared 18080 server is still running; without this the start kills it as an old version
    '--project.skipKillSelf=true',
  ], { cwd: PROJECT_ROOT, stdio: 'pipe' });
  proc.stdout.on('data', (d) => { out += d.toString('utf8'); });
  proc.stderr.on('data', (d) => { out += d.toString('utf8'); });
  try {
    await expect.poll(() => out, { timeout: 90000 }).toMatch(/Upstream data check: \d+ invalid row\(s\)/);
    await waitForHttp(60000);
  } finally {
    await stop(proc);
  }
  return out;
}

function seedLegacyRows() {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    db.exec("INSERT INTO upstream(id,name,proxy_type,monitor,config_mode,raw_content) VALUES"
      + "('u1','api','0','0','legacy',NULL),"
      + "('u2',NULL,'0','0','legacy',NULL),"
      + "('u4','old',NULL,'0','legacy',NULL),"
      + "('u5','x','2','0','legacy',NULL),"
      + "('b1','blk','0','0','block','{'),"
      + "('b2','blk2','0','0','block',NULL)");
    db.exec("INSERT INTO upstream_server(id,upstream_id,server,port,status,monitor_status,enable) VALUES"
      + "('s1','u1','10.0.0.1','80','none','-1','1'),"
      + "('s3','u1',NULL,'80','none','-1','1'),"
      + "('s4','nope','10.0.0.1','70000','none','-1','1'),"
      + "('s5','u2','10.0.0.1','80','bad','-1','1'),"
      + "('s6','u1','10.0.0.1','80','','-1','1')");
  } finally {
    db.close();
  }
}

function proxyTypeOfU4() {
  const db = new DatabaseSync(DB_FILE, { readOnly: true, timeout: 5000 });
  try {
    return db.prepare("SELECT proxy_type FROM upstream WHERE id = 'u4'").get().proxy_type;
  } finally {
    db.close();
  }
}

function scanLines(out) {
  const warnings = out.split(/\r?\n/)
    .map((line) => {
      const i = line.indexOf('Invalid upstream data: ');
      return i < 0 ? null : line.slice(i).trim();
    })
    .filter(Boolean)
    .sort();
  const summary = (out.match(/Upstream data check: \d+ invalid row\(s\)/g) || []);
  return { warnings, summary };
}

test.describe('E-615 legacy NULL upstream proxy_type startup scan', () => {
  test.beforeAll(() => {
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });
  });

  test.afterAll(() => {
    // Cleanup, not the behaviour under test: a leftover handle on Windows must not fail the suite.
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.warn(`failed to remove ${DATA_DIR} (test result unaffected): ${e.message}`);
    }
  });

  test('NULL proxy_type stays NULL and is listed with the other 6 rows on every restart', async () => {
    test.setTimeout(360000);

    const clean = scanLines(await startOnce());
    expect(clean.summary).toEqual(['Upstream data check: 0 invalid row(s)']);
    expect(clean.warnings).toEqual([]);

    seedLegacyRows();
    expect(proxyTypeOfU4()).toBeNull();

    for (const run of [1, 2]) {
      const result = scanLines(await startOnce());
      expect(result.warnings, `restart ${run} warnings`).toEqual(EXPECTED_WARNINGS);
      expect(result.summary, `restart ${run} summary`).toEqual(['Upstream data check: 7 invalid row(s)']);
      expect(proxyTypeOfU4(), `restart ${run} u4.proxy_type`).toBeNull();
    }
  });
});
