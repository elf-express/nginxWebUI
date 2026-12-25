const { BASE_URL, apiCsrfHeaders } = require('../helpers');

/**
 * 以 api（APIRequestContext）的身分用 Node 的 fetch 送請求：內容不會被 Playwright 錄進 trace，用在會傳私鑰的請求。
 * 自訂 header（例如 API 帳號的 token）從 api 讀不到，要由 headers 傳入；帶 token 的請求不需要 CSRF token。
 */
async function untraced(api, url, { method = 'GET', params, form, file, headers = {} } = {}) {
  const csrf = method === 'POST' && !headers.token ? await apiCsrfHeaders(api) : {};
  const { cookies } = await api.storageState();
  const target = new URL(url, BASE_URL);
  for (const [name, value] of Object.entries(params ?? {})) target.searchParams.set(name, value);
  let body;
  if (file) {
    body = new FormData();
    body.set('file', new Blob([file.buffer], { type: file.mimeType }), file.name);
  } else if (form) {
    body = new URLSearchParams(form);
  }
  const response = await fetch(target, {
    method,
    headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '), ...csrf, ...headers },
    body,
  });
  const content = Buffer.from(await response.arrayBuffer());
  return {
    status: () => response.status,
    body: async () => content,
    json: async () => JSON.parse(content.toString('utf8')),
  };
}

module.exports = { untraced };
