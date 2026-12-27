/**
 * E-857: the isolated instance fixture must not leave a process or a data directory behind, whether
 * stop() is called or startInstance() fails half way. Port 18097 is used by no other spec.
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { startInstance } = require('./fixtures/e647-instance');

const PORT = 18097;
const INSTANCE_DATA = path.join(__dirname, 'test-data', 'e647');

const dataDirs = () => (fs.existsSync(INSTANCE_DATA) ? fs.readdirSync(INSTANCE_DATA).sort() : []);
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'e857-'));
const ended = (proc) => proc.exitCode !== null || proc.signalCode !== null;

/** Error code of a connection attempt to the port, or 'CONNECTED' when something still listens there. */
function connectResult() {
  return new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve('CONNECTED'); });
    socket.once('error', (err) => resolve(err.code));
  });
}

/** Result of signal 0: 'ALIVE', or the error code (ESRCH once the process is gone). */
function pidState(pid) {
  try {
    process.kill(pid, 0);
    return 'ALIVE';
  } catch (err) {
    return err.code;
  }
}

async function withEnv(name, value, run) {
  const old = process.env[name];
  process.env[name] = value;
  try {
    return await run();
  } finally {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  }
}

/** Remove what a failing case left behind, so that one red test does not break the next one. */
async function sweep(before, pid, ...temps) {
  if (pid && pidState(pid) === 'ALIVE') {
    process.kill(pid, 'SIGKILL');
    await expect.poll(() => pidState(pid), { timeout: 5000 }).toBe('ESRCH');
  }
  const left = dataDirs().filter((name) => !before.includes(name)).map((name) => path.join(INSTANCE_DATA, name));
  for (const dir of [...left, ...temps]) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/**
 * A java that starts, answers every request with success:false and records its pid. The shell script must
 * exec node: without it the fixture would signal the shell and the recorded pid would be a grandchild.
 */
function fakeJavaHome(home, pidFile) {
  const script = path.join(home, 'fake-java.js');
  fs.writeFileSync(script, `
const port = Number(process.argv.find((a) => a.startsWith('--server.port=')).split('=')[1]);
require('fs').writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, ppid: process.ppid }));
require('http').createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end('{"success":false}');
}).listen(port);
`);
  fs.mkdirSync(path.join(home, 'bin'));
  const java = path.join(home, 'bin', 'java');
  fs.writeFileSync(java, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  fs.chmodSync(java, 0o755);
}

test.describe('isolated instance cleanup', () => {
  test('stop waits for the process and removes the data directory', async () => {
    const before = dataDirs();
    let instance;
    try {
      instance = await startInstance(PORT);
      expect(fs.existsSync(instance.dataDir)).toBe(true);
      await instance.stop();
      expect(ended(instance.proc)).toBe(true);
      expect(await connectResult()).toBe('ECONNREFUSED');
      expect(fs.existsSync(instance.dataDir)).toBe(false);
    } finally {
      await sweep(before, instance?.proc.pid);
    }
  });

  test('stop twice does not throw', async () => {
    const before = dataDirs();
    let instance;
    try {
      instance = await startInstance(PORT);
      await instance.stop();
      await instance.stop();
    } finally {
      await sweep(before, instance?.proc.pid);
    }
  });

  test('stop refuses a directory outside test-data/e647', async () => {
    const before = dataDirs();
    const outside = tempDir();
    let instance;
    try {
      instance = await startInstance(PORT);
      instance.dataDir = outside;
      await expect(instance.stop()).rejects.toThrow(/not an instance data directory/);
      expect(fs.existsSync(outside)).toBe(true);
      expect(ended(instance.proc)).toBe(true);
    } finally {
      await sweep(before, instance?.proc.pid, outside);
    }
  });

  test('startInstance cleans up when the jar is missing', async () => {
    const before = dataDirs();
    const home = tempDir();
    try {
      await withEnv('E647_JAR', path.join(home, 'missing.jar'), async () => {
        await expect(startInstance(PORT)).rejects.toThrow(/failed to start/);
      });
      expect(dataDirs()).toEqual(before);
    } finally {
      await sweep(before, null, home);
    }
  });

  test('startInstance stops a running process when login fails', async () => {
    test.skip(process.platform === 'win32', 'the fake java is a shell script');
    const before = dataDirs();
    const home = tempDir();
    const pidFile = path.join(home, 'pid.json');
    let pid;
    try {
      fakeJavaHome(home, pidFile);
      await withEnv('JAVA_HOME', home, async () => {
        await expect(startInstance(PORT)).rejects.toThrow(/root login failed/);
      });
      const recorded = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
      pid = recorded.pid;
      // Its parent is this worker, so the recorded pid is the process that the fixture spawned (proc.pid).
      expect(recorded.ppid).toBe(process.pid);
      expect(dataDirs()).toEqual(before);
      expect(pidState(pid)).toBe('ESRCH');
      expect(await connectResult()).toBe('ECONNREFUSED');
    } finally {
      await sweep(before, pid, home);
    }
  });

  test('startInstance fails cleanly when java cannot be started', async () => {
    const before = dataDirs();
    const home = tempDir();
    try {
      const started = Date.now();
      await withEnv('JAVA_HOME', home, async () => {
        await expect(startInstance(PORT)).rejects.toThrow(/failed to start/);
      });
      // 30 seconds of waiting for the port; the 15 seconds of waiting for an end must not be added.
      expect(Date.now() - started).toBeLessThan(45000);
      expect(dataDirs()).toEqual(before);
    } finally {
      await sweep(before, null, home);
    }
  });
});
