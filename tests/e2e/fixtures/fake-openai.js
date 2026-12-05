// E-383 E2E 用的假 OpenAI 相容服務：只回 POST /v1/chat/completions，內容取 state.reply
const http = require('http');

async function startFakeOpenAi() {
  const state = { requests: [], reply: 'OK', status: 200 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      state.requests.push({ path: req.url, auth: req.headers.authorization || '', body });
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(state.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: state.reply } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { startFakeOpenAi };
