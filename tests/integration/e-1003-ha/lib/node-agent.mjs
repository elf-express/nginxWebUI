import { HttpSession } from './http.mjs';

/**
 * 一台主機的黑箱操作端：只透過對外的 HTTP API（與既有管理頁 API）操作。
 * HA 端點路徑與回應形狀來自 E-1003「介面」與 E-1003 API 契約 v1。
 */
export class NodeClient {
  constructor(cfg, host, { label = '' } = {}) {
    this.cfg = cfg;
    this.host = host;
    this.label = label || host;
    this.baseUrl = `http://${host}:${cfg.mgmtPort}`;
    this.session = new HttpSession(this.baseUrl, {
      name: this.label,
      defaultTimeoutMs: cfg.timeouts.requestMs,
    });
    this.user = cfg.adminUser;
    this.password = cfg.adminPass;
    this.loggedIn = false;
  }

  async login(user = this.user, pass = this.password) {
    await this.session.login(user, pass, { captcha: this.cfg.captcha });
    this.user = user;
    this.password = pass;
    this.loggedIn = true;
    return this;
  }

  async relogin() {
    return this.login(this.user, this.password);
  }

  /** 呼叫 /adminPage/<path>，回傳 {ok, http, body, res}；ok 需 HTTP 200 且 JSON success===true */
  async api(path, form = {}, opts = {}) {
    const res = await this.session.postRaw(`/adminPage/${path}`, form, opts);
    const body = res.json;
    return {
      ok: res.status === 200 && !!body && body.success === true,
      http: res.status,
      body,
      res,
    };
  }

  mustOk(path, form = {}, opts = {}) {
    return this.api(path, form, opts).then((r) => {
      if (!r.ok) {
        const msg = r.body?.msg ?? r.body?.error ?? r.res.error ?? r.res.text?.slice(0, 200);
        throw new Error(`${this.label} ${path} 失敗：http=${r.http} status=${r.body?.status} msg=${msg}`);
      }
      return r;
    });
  }

  // ---- E-1003 主備端點 ----

  async status() {
    const r = await this.mustOk('remote/ha/status', {});
    return r.body;
  }

  async statusObj() {
    const body = await this.status();
    if (!body.obj || typeof body.obj !== 'object') {
      throw new Error(`${this.label} status 沒有 obj：${JSON.stringify(body).slice(0, 300)}`);
    }
    return body.obj;
  }

  haPost(action, form = {}, opts = {}) {
    return this.api(`remote/ha/${action}`, form, opts);
  }

  async requestHa(form) {
    return this.haPost('request', form);
  }

  async confirmHa(form) {
    return this.haPost('confirm', form);
  }

  async cancelRequestHa() {
    return this.haPost('cancelRequest', {});
  }

  async disableHa() {
    return this.haPost('disable', {});
  }

  // ---- 既有管理 API（建立測試資料與觀察用）----

  async adminRecords() {
    const r = await this.mustOk('admin/pageData', { curr: '1', limit: '100' });
    const records = r.body?.obj?.records ?? r.body?.data ?? [];
    if (!Array.isArray(records)) {
      throw new Error(`${this.label} admin/pageData 沒有 records：${JSON.stringify(r.body).slice(0, 300)}`);
    }
    return records;
  }

  async setUserPassword(id, pass) {
    const r = await this.api('admin/changePassOver', { id: String(id), pass, auth: 'false' });
    if (!r.ok) {
      throw new Error(`${this.label} admin/changePassOver 失敗：http=${r.http} msg=${r.body?.msg}`);
    }
  }

  async ensureUser({ name, pass, type }) {
    let records = await this.adminRecords();
    let record = records.find((x) => x.name === name);
    if (!record) {
      const added = await this.api('admin/addOver', { name, api: 'false', type: String(type) });
      if (!added.ok) {
        throw new Error(`${this.label} admin/addOver(${name}) 失敗：http=${added.http} msg=${added.body?.msg}`);
      }
      records = await this.adminRecords();
      record = records.find((x) => x.name === name);
    }
    if (!record) throw new Error(`${this.label} 找不到剛建立的使用者 ${name}`);
    await this.setUserPassword(record.id, pass);
    return record;
  }

  async changeAdminPassword(name, newPass) {
    const records = await this.adminRecords();
    const record = records.find((x) => x.name === name);
    if (!record) throw new Error(`${this.label} 找不到使用者 ${name}`);
    await this.setUserPassword(record.id, newPass);
    if (name === this.user) this.password = newPass;
  }

  async addServer({ listen = '80', serverName = '', def = 0, returnValue, locationJson, descr = '' } = {}) {
    const serverJson = {
      listen: String(listen),
      serverName,
      proxyType: 0,
      def: Number(def),
      enable: true,
      ssl: 0,
      http2: 0,
      descr,
    };
    const form = {
      serverJson: JSON.stringify(serverJson),
      serverParamJson: JSON.stringify(
        returnValue === undefined ? [] : [{ name: 'return', value: returnValue }],
      ),
      locationJson: JSON.stringify(locationJson || []),
    };
    const r = await this.api('server/addOver', form);
    if (!r.ok) {
      throw new Error(`${this.label} server/addOver 失敗：http=${r.http} msg=${r.body?.msg}`);
    }
    return r.body;
  }

  async deleteServer(id) {
    return this.api('server/del', { id: String(id) });
  }

  async serverRecords() {
    const r = await this.mustOk('server/pageData', { curr: '1', limit: '100' });
    return r.body?.obj?.records ?? r.body?.obj?.list ?? r.body?.data ?? [];
  }

  /** 套用目前資料庫的設定：conf/replace（不帶 json 表示由資料庫產生）→ conf/reload */
  async applyConfig() {
    const replace = await this.api('conf/replace', {});
    if (!replace.ok) {
      throw new Error(`${this.label} conf/replace 失敗：http=${replace.http} msg=${replace.body?.msg}`);
    }
    const reload = await this.api('conf/reload', {});
    if (!reload.ok) {
      throw new Error(`${this.label} conf/reload 失敗：http=${reload.http} msg=${reload.body?.msg}`);
    }
    const output = String(reload.body?.obj ?? '');
    if (/\[emerg\]|\[error\]/.test(output)) {
      throw new Error(`${this.label} conf/reload 輸出含錯誤：${output.slice(0, 500)}`);
    }
    return { replace: replace.body, reload: reload.body, output };
  }

  async saveSmtp({ host, port, user, from, pass, ssl = 'false', interval = '30' }) {
    const r = await this.api('admin/updateMailSetting', {
      mail_host: host,
      mail_port: String(port),
      mail_user: user,
      mail_from: from,
      mail_pass: pass,
      mail_ssl: ssl,
      mail_interval: String(interval),
    });
    if (!r.ok) {
      throw new Error(`${this.label} admin/updateMailSetting 失敗：http=${r.http} msg=${r.body?.msg}`);
    }
    return r.body;
  }

  async saveRecipients({ mail, nginxMonitor = 'false' }) {
    const r = await this.api('remote/nginxOver', { mail, nginxMonitor });
    if (!r.ok) {
      throw new Error(`${this.label} remote/nginxOver 失敗：http=${r.http} msg=${r.body?.msg}`);
    }
    return r.body;
  }

  async readRecipients() {
    const r = await this.mustOk('remote/nginxStatus', {});
    return r.body.obj || {};
  }

  async readMailSetting() {
    const r = await this.mustOk('admin/getMailSetting', {});
    return r.body.obj || {};
  }

  async versionInfo() {
    const r = await this.api('remote/version', {});
    return r.body;
  }

  async logout() {
    try {
      await this.api('login/logout', {}, { csrf: true });
    } catch {
      // 登出只為清理 session，失敗不影響測試
    }
    this.loggedIn = false;
  }
}

/** 共用：判斷 status 的 phase/enabled 是否為指定狀態 */
export function isPhase(statusObj, phase) {
  return statusObj?.phase === phase;
}

export function isDisabled(statusObj) {
  return statusObj?.phase === 'off' && statusObj?.enabled === false;
}
