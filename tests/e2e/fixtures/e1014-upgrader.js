/**
 * E-1014: stands in for the upgrader service. It listens on dir/upgrader.sock, writes dir/progress.json and
 * accepts the same requests in the same phases as com.cym.upgrade.UpgradeJob. What the real service does in the
 * background never happens by itself: a test calls advance(). Linux only, and dir must be short, because a
 * socket path has a limit of 107 bytes.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { projectVersion } = require('../helpers');

const LEGAL = {
  idle: ['prepare', 'status'],
  preparing: ['status'],
  prepared: ['execute', 'confirm', 'rollback', 'status'],
  executing: ['status'],
  executed: ['confirm', 'rollback', 'status'],
  rollingBack: ['status'],
  selfReplacing: ['status'],
  done: ['prepare', 'status'],
};
const EMPTY = {
  phase: 'idle', jobId: null, from: null, to: null, result: null, failedStep: null, reason: null, warnings: [],
  backupPath: null, updatedAt: 0,
};

async function startUpgrader(dir) {
  const socketPath = path.join(dir, 'upgrader.sock');
  const file = path.join(dir, 'progress.json');
  const connections = new Set();

  const upgrader = {
    /** Every request received, in order; a line that is not JSON is kept as { invalid: line } */
    requests: [],
    /** op → code: refuse this op even when the phase allows it */
    refusals: {},
    progress: { ...EMPTY },

    /** Finish what the real service does in the background: change the progress and write the file */
    advance(changes) {
      this.progress = { ...this.progress, ...changes, updatedAt: Date.now() };
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.progress));
      fs.renameSync(`${file}.tmp`, file);
    },

    /** Start listening; after close() it goes on with the same progress */
    async open() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, () => {
          server.off('error', reject);
          resolve();
        });
      });
    },

    /** Stop answering: node removes the socket file as well */
    async close() {
      if (!server.listening) return;
      const closed = new Promise((resolve) => { server.close(resolve); });
      for (const connection of connections) connection.destroy();
      await closed;
    },
  };

  function refusal({ op, jobId }) {
    if (!LEGAL[upgrader.progress.phase].includes(op)) return 'phase';
    const known = jobId === upgrader.progress.jobId;
    if (op === 'prepare' ? known : jobId && !known) return 'jobId';
    return upgrader.refusals[op] ?? null;
  }

  function answer(line) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      upgrader.requests.push({ invalid: line });
      return { ...upgrader.progress, refused: 'request' };
    }
    upgrader.requests.push(request);
    const refused = refusal(request);
    if (!refused) {
      const replaced = upgrader.progress.phase === 'executed';
      if (request.op === 'prepare') {
        upgrader.advance({ ...EMPTY, phase: 'preparing', jobId: request.jobId, from: projectVersion(), to: request.version });
      } else if (request.op === 'execute') {
        upgrader.advance({ phase: 'executing' });
      } else if (request.op === 'confirm') {
        upgrader.advance(replaced ? { phase: 'selfReplacing' } : { phase: 'done', result: 'stopped' });
      } else if (request.op === 'rollback') {
        upgrader.advance(replaced ? { phase: 'rollingBack' } : { phase: 'done', result: 'stopped' });
      }
    }
    return { ...upgrader.progress, refused };
  }

  const server = net.createServer((connection) => {
    connections.add(connection);
    connection.on('close', () => connections.delete(connection));
    connection.on('error', () => {});
    connection.setEncoding('utf8');
    let line = '';
    connection.on('data', (chunk) => {
      line += chunk;
      if (line.endsWith('\n')) connection.end(`${JSON.stringify(answer(line))}\n`);
    });
  });

  await upgrader.open();
  return upgrader;
}

module.exports = { startUpgrader };
