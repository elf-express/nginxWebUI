/**
 * 最小 HTTP client：自己存 cookie、表單用 x-www-form-urlencoded、POST 不自動跟轉址。
 * 登入流程與既有 nginxWebUI 相同：getCode -> login（兩次 base64）-> GET 頁面拿 NWUI_CSRF。
 */

export const b64 = (value) => Buffer.from(String(value), 'utf8').toString('base64');
const loginField = (value) => b64(b64(value));

export class HttpSession {
  constructor(baseUrl, { defaultTimeoutMs = 200000, name = '' } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.cookies = new Map();
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.name = name;
  }

  cookie(name) {
    return this.cookies.get(name);
  }

  get csrf() {
    return this.cookie('NWUI_CSRF') || '';
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  storeCookies(res) {
    const raw =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')]
          : [];
    for (const line of raw) {
      const first = line.split(';')[0];
      const idx = first.indexOf('=');
      if (idx <= 0) continue;
      const name = first.slice(0, idx).trim();
      const value = first.slice(idx + 1).trim();
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(method, path, { form, headers = {}, timeoutMs, csrf = true, body } = {}) {
    const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
    const finalHeaders = { ...headers };
    if (csrf && this.csrf && finalHeaders['X-CSRF-Token'] === undefined) {
      finalHeaders['X-CSRF-Token'] = this.csrf;
    }
    const cookie = this.cookieHeader();
    if (cookie && finalHeaders.Cookie === undefined) finalHeaders.Cookie = cookie;

    let payload = body;
    if (form !== undefined) {
      payload = new URLSearchParams(
        Object.entries(form).filter(([, v]) => v !== undefined),
      ).toString();
      finalHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || this.defaultTimeoutMs);
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method,
        headers: finalHeaders,
        body: payload,
        redirect: 'manual',
        signal: controller.signal,
      });
      this.storeCookies(res);
      const text = await res.text();
      let json = null;
      const type = res.headers.get('content-type') || '';
      if (type.includes('json') || /^\s*[\[{]/.test(text)) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return {
        status: res.status,
        headers: res.headers,
        location: res.headers.get('location'),
        text,
        json,
        url,
        method,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return {
          status: 0,
          headers: new Headers(),
          location: null,
          text: '',
          json: null,
          url,
          method,
          durationMs: Date.now() - started,
          error: `timeout ${timeoutMs || this.defaultTimeoutMs}ms`,
        };
      }
      return {
        status: 0,
        headers: new Headers(),
        location: null,
        text: '',
        json: null,
        url,
        method,
        durationMs: Date.now() - started,
        error: err?.message || String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async get(path, opts = {}) {
    let res = await this.request('GET', path, { ...opts, csrf: false });
    let hops = 0;
    while (res.status >= 300 && res.status < 400 && res.location && hops < 5) {
      hops += 1;
      const next = new URL(res.location, this.baseUrl).toString();
      res = await this.request('GET', next, { ...opts, csrf: false });
    }
    return res;
  }

  async postRaw(path, form = {}, opts = {}) {
    return this.request('POST', path, { ...opts, form });
  }

  async post(path, form = {}, opts = {}) {
    const res = await this.postRaw(path, form, opts);
    return res.json ?? { success: false, http: res.status, text: res.text.slice(0, 500), error: res.error };
  }

  async login(user, pass, { authCode = '', captcha } = {}) {
    if (!captcha) throw new Error('login 需要測試覆寫檔的固定驗證碼（不寫在程式碼）');
    this.cookies.clear();
    await this.get('/adminPage/login/getCode');
    const res = await this.post(
      '/adminPage/login/login',
      {
        name: loginField(user),
        pass: loginField(pass),
        code: loginField(captcha),
        authCode: loginField(authCode),
      },
      { csrf: false },
    );
    if (!res || res.success !== true) {
      throw new Error(
        `登入失敗 ${this.name || user}@${this.baseUrl}：${res?.msg || res?.http || res?.error || 'unknown'}`,
      );
    }
    for (const page of ['/adminPage/monitor', '/adminPage/conf', '/']) {
      const pageRes = await this.get(page);
      if (this.csrf) break;
      if (pageRes.status >= 400) continue;
    }
    if (!this.csrf) {
      throw new Error(`登入後拿不到 NWUI_CSRF cookie：${this.baseUrl}`);
    }
    return this;
  }
}
