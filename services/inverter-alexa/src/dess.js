// Read-only client for the DESS Monitor / SmartESS cloud API.
//
// This is the same service the SmartESS phone app talks to. Signing follows the
// scheme used by the open-source Home Assistant integrations: the first request
// is signed with sha1(password); every later one with the session secret+token.
// Only read actions are ever sent. No control action (ctrlDevice) exists here.
import { createHash } from "node:crypto";

export const PROFILES = {
  // SmartESS and DESS Monitor accounts.
  dessmonitor_ess: {
    baseUrl: "https://api.dessmonitor.com/public/",
    authAction: "authSource",
    source: "1",
  },
  // ShineMonitor accounts (a different brand of the same platform).
  shinemonitor_solar: {
    baseUrl: "https://ios.shinemonitor.com/public/",
    authAction: "auth",
    source: "0",
  },
};

// Public application key that the platform's own clients send at sign-in.
const COMPANY_KEY = "bnrl_frRFjEz8Mkn";
const REQUEST_TIMEOUT_MS = 12_000;
const TOKEN_SAFETY_MARGIN_S = 120;

const sha1 = (text) => createHash("sha1").update(text).digest("hex").toLowerCase();

// quote_plus: the signed string must equal what is transmitted byte for byte.
const quotePlus = (value) =>
  encodeURIComponent(String(value))
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");

export class DessError extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = "DessError";
    this.code = code;
  }
}

export class DessClient {
  /**
   * @param {{username:string,password:string,profile?:string,fetchImpl?:typeof fetch,now?:()=>number}} options
   */
  constructor({ username, password, profile = "dessmonitor_ess", fetchImpl = fetch, now = () => Date.now() }) {
    if (!username || !password) throw new DessError("Missing account credentials");
    if (!PROFILES[profile]) throw new DessError(`Unknown profile: ${profile}`);
    this.username = username;
    this.password = password;
    this.profile = PROFILES[profile];
    this.fetch = fetchImpl;
    this.now = now;
    this.token = null;
    this.secret = null;
    this.tokenExpiresAt = 0;
  }

  /** @param {string} action @param {Record<string, string|number>} [params] */
  async #call(action, params = {}) {
    const isAuth = action === this.profile.authAction;
    if (!isAuth) await this.#ensureToken();

    const salt = String(this.now());
    let actionString = `&action=${action}`;
    for (const [key, value] of Object.entries(params)) {
      actionString += `&${key}=${quotePlus(value)}`;
    }
    const signature =
      this.token && this.secret && !isAuth
        ? sha1(`${salt}${this.secret}${this.token}${actionString}`)
        : sha1(`${salt}${sha1(this.password)}${actionString}`);

    let url = `${this.profile.baseUrl}?sign=${signature}&salt=${salt}`;
    if (this.token && !isAuth) url += `&token=${this.token}`;
    url += actionString;

    let response;
    try {
      response = await this.fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      // The URL carries the signature; never let it travel in the message.
      throw new DessError(`Request failed (${error?.name ?? "error"})`);
    }
    if (!response.ok) throw new DessError(`Server returned HTTP ${response.status}`);

    let body;
    try {
      body = await response.json();
    } catch {
      throw new DessError("Invalid response from server");
    }
    if (!body || typeof body !== "object") throw new DessError("Invalid response from server");
    if ((body.err ?? 0) !== 0) {
      throw new DessError(String(body.desc ?? `API error ${body.err}`), Number.isInteger(body.err) ? body.err : null);
    }
    return body;
  }

  async #ensureToken() {
    if (this.token && this.now() < this.tokenExpiresAt) return;
    await this.authenticate();
  }

  async authenticate() {
    this.token = null;
    this.secret = null;
    const body = await this.#call(this.profile.authAction, {
      usr: this.username,
      "company-key": COMPANY_KEY,
      source: this.profile.source,
      _app_client_: "web",
      _app_id_: "visionex-inverter-alexa",
      _app_version_: "1.0.0",
    });
    const data = body.dat;
    if (
      !data ||
      typeof data.token !== "string" ||
      !data.token ||
      typeof data.secret !== "string" ||
      !data.secret ||
      !Number.isInteger(data.expire) ||
      data.expire <= 0
    ) {
      throw new DessError("Invalid authentication data");
    }
    this.token = data.token;
    this.secret = data.secret;
    this.tokenExpiresAt = this.now() + Math.max(data.expire - TOKEN_SAFETY_MARGIN_S, 30) * 1000;
  }

  /** Every inverter on the account as {pn, sn, devcode, devaddr}. */
  async listDevices() {
    const plants = (await this.#call("queryPlants", { pagesize: 50 })).dat?.plant ?? [];
    const devices = [];
    for (const plant of plants) {
      const collectors = await this.#collectorsOf(plant.pid);
      for (const collector of collectors) {
        const dat = (await this.#call("queryCollectorDevices", { pn: collector.pn })).dat ?? {};
        for (const dev of dat.dev ?? []) {
          devices.push({ pn: collector.pn, sn: dev.sn, devcode: dev.devcode, devaddr: dev.devaddr });
        }
      }
    }
    return devices;
  }

  async #collectorsOf(pid) {
    const collectors = [];
    for (let page = 0; page < 20; page += 1) {
      const dat = (await this.#call("webQueryCollectorsEs", { pid, page, pagesize: 50 })).dat;
      const batch = dat?.collector ?? [];
      if (!batch.length) break;
      collectors.push(...batch);
      if (batch.length < 50 || (Number.isInteger(dat.total) && dat.total > 0 && collectors.length >= dat.total)) break;
    }
    return collectors;
  }

  /** Latest readings of one inverter, as a flat list of {title, value, unit}. */
  async lastData({ pn, sn, devcode, devaddr }) {
    const body = await this.#call("queryDeviceLastData", { pn, devcode, devaddr, sn, i18n: "en" });
    return normalizeLastData(body.dat);
  }
}

/**
 * The platform answers either with a flat list ({title,val,unit}) or with
 * {gts, pars:{group:[{name,val,unit}]}}. Accept both, keep only what is usable.
 */
export function normalizeLastData(dat) {
  const rows = [];
  const push = (title, val, unit) => {
    if (typeof title === "string" && title.trim()) {
      rows.push({ title: title.trim(), value: val, unit: typeof unit === "string" ? unit : "" });
    }
  };
  if (Array.isArray(dat)) {
    for (const point of dat) push(point?.title ?? point?.name, point?.val, point?.unit);
  } else if (dat && typeof dat === "object" && dat.pars && typeof dat.pars === "object") {
    for (const group of Object.values(dat.pars)) {
      if (Array.isArray(group)) for (const point of group) push(point?.name ?? point?.title, point?.val, point?.unit);
    }
  }
  return rows;
}
