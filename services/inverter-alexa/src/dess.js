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
// Read-only actions that return an inverter's latest values.
const READ_ACTIONS = ["queryDeviceLastData", "queryDeviceParsEs", "querySPDeviceLastData"];
const TOKEN_SAFETY_MARGIN_S = 120;

const sha1 = (text) => createHash("sha1").update(text).digest("hex").toLowerCase();

// quote_plus: the signed string must equal what is transmitted byte for byte.
const quotePlus = (value) =>
  encodeURIComponent(String(value))
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");

// The platform's error text can embed the device's serial and collector numbers
// ("ERR_FORMAT_ERROR(pn: ..., sn: ...)"). This repository's logs are public, so
// keep only the leading error name.
export const safeDescription = (text) =>
  String(text).replace(/\(.*$/s, "").replace(/\b[A-Za-z0-9]{10,}\b/g, "***").trim().slice(0, 80);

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
      throw new DessError(safeDescription(body.desc ?? `API error ${body.err}`), Number.isInteger(body.err) ? body.err : null);
    }
    return body;
  }

  /** One read-only request, for diagnostics. Only actions named in SURVEY reach it. */
  async callRead(action, params) {
    if (!SURVEY.some(([name]) => name === action)) throw new DessError("Action not allowed");
    return this.#call(action, params);
  }

  async #ensureToken() {
    if (this.token && this.now() < this.tokenExpiresAt) return;
    // Parallel reads share one sign-in; a second one would void the first.
    this.signingIn ??= this.authenticate().finally(() => {
      this.signingIn = null;
    });
    await this.signingIn;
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
        (this.collectors ??= []).push({ pid: plant.pid, pn: collector.pn });
        for (const dev of await this.#devicesOf(collector.pn)) {
          devices.push({ pn: collector.pn, sn: dev.sn, devcode: dev.devcode, devaddr: dev.devaddr, devtype: dev.devtype, status: dev.status });
        }
      }
    }
    // A collector can also list placeholder entries whose device code is 0 and
    // whose reads are refused; real inverters go first.
    devices.sort((a, b) => Number(b.devcode > 0) - Number(a.devcode > 0));
    this.summary = devices.map((d) => `devtype=${d.devtype ?? "-"} devcode=${d.devcode} devaddr=${d.devaddr} status=${d.status ?? "-"}`);
    return devices;
  }

  /** Today's production in kWh as the platform's own device list states it, or null. */
  async energyToday(devices) {
    let total = null;
    for (const pn of new Set(devices.map((d) => d.pn))) {
      const listed = (await this.#call("webQueryDeviceEs", { pn, page: 0, pagesize: 50 })).dat?.device ?? [];
      for (const entry of listed) {
        if (!devices.some((d) => d.pn === pn && d.sn === entry.sn && d.devaddr === entry.devaddr && d.devcode === entry.devcode)) continue;
        const kwh = Number.parseFloat(entry.energyToday);
        if (Number.isFinite(kwh) && kwh >= 0) total = (total ?? 0) + kwh;
      }
    }
    return total;
  }

  // The device list the platform's own app uses; it carries the real device code.
  async #devicesOf(pn) {
    try {
      const listed = (await this.#call("webQueryDeviceEs", { pn, page: 0, pagesize: 50 })).dat?.device ?? [];
      if (listed.length) return listed;
    } catch (error) {
      if (error?.code == null) throw error;
    }
    return (await this.#call("queryCollectorDevices", { pn })).dat?.dev ?? [];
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
    // Different inverter families answer different read actions. Try the one that
    // worked last time first, then the others; all are read-only.
    const order = this.readAction
      ? [this.readAction, ...READ_ACTIONS.filter((a) => a !== this.readAction)]
      : READ_ACTIONS;
    let failure = null;
    for (const action of order) {
      try {
        const body = await this.#call(action, { pn, devcode, devaddr, sn, i18n: "en" });
        const rows = normalizeLastData(body.dat);
        if (!rows.length) continue;
        this.readAction = action;
        if (action === "querySPDeviceLastData") return this.#withSummary(rows, { pn, devcode, devaddr, sn });
        return this.#dated(rows, { pn, devcode, devaddr, sn });
      } catch (error) {
        if (error?.code == null) throw error; // transport or sign-in problem: do not mask it
        failure = error;
        (this.attempts ??= []).push(`${action}: ${error.message} (code ${error.code})`);
      }
    }
    if (failure) throw failure;
    return [];
  }

  // The other reply shapes state the sample time as text in the platform's own
  // time zone (seen eight hours ahead of UTC), so it cannot be compared with a
  // clock. Only the millisecond stamp is trusted; without it the rows are undated.
  async #dated(rows, device) {
    const undated = rows.filter((r) => !/^timestamp$/i.test(r.title));
    try {
      const body = await this.#call("querySPDeviceLastData", { ...device, i18n: "en" });
      const gts = String(body.dat?.gts ?? "");
      return /^\d{13}$/.test(gts) ? [...undated, { title: "Timestamp", value: gts, unit: "" }] : undated;
    } catch (error) {
      if (error?.code == null) throw error;
      return undated;
    }
  }

  // The "par" shape leaves out some readings (the house load in watts among
  // them). The platform's summary list is asked for whatever is missing.
  async #withSummary(rows, device) {
    try {
      const body = await this.#call("queryDeviceParsEs", { ...device, i18n: "en" });
      const known = new Set(rows.map((r) => r.title.toLowerCase()));
      const extra = normalizeLastData(body.dat?.parameter ?? []).filter((r) => !known.has(r.title.toLowerCase()));
      return [...rows, ...extra];
    } catch {
      return rows; // extra information: its failure must not cost the reading
    }
  }
}

// Structure of a reply, never its values: key names, list lengths and the
// titles of reading rows. Safe to print in a public log.
export function describeShape(value, depth = 0) {
  if (Array.isArray(value)) {
    return `list(${value.length})${value.length && depth < 4 ? " of " + describeShape(value[0], depth + 1) : ""}`;
  }
  if (value && typeof value === "object") {
    if (depth >= 4) return "{...}";
    return "{" + Object.entries(value).map(([k, v]) => `${k}:${describeShape(v, depth + 1)}`).join(", ") + "}";
  }
  return typeof value === "string" ? "text" : typeof value;
}

// Read-only actions worth trying when the usual one is refused. Never a control action.
const SURVEY = [
  ["webQueryDeviceEs", (c) => ({ pn: c.pn, page: 0, pagesize: 50 })],
  ["queryDeviceEnergyFlowEs", (d) => ({ pn: d.pn, devcode: d.devcode, devaddr: d.devaddr, sn: d.sn })],
  ["queryDeviceParsEs", (d) => ({ pn: d.pn, devcode: d.devcode, devaddr: d.devaddr, sn: d.sn })],
  ["queryDeviceLastData", (d) => ({ pn: d.pn, devcode: d.devcode, devaddr: d.devaddr, sn: d.sn, i18n: "en" })],
  ["querySPDeviceLastData", (d) => ({ pn: d.pn, devcode: d.devcode, devaddr: d.devaddr, sn: d.sn, i18n: "en" })],
  ["queryDeviceDataOneDay", (d) => ({ pn: d.pn, devcode: d.devcode, devaddr: d.devaddr, sn: d.sn, date: new Date().toISOString().slice(0, 10) })],
];

export async function survey(client) {
  const devices = await client.listDevices();
  const lines = [];
  for (const line of client.summary ?? []) lines.push(`device ${line}`);
  for (const [index, device] of devices.slice(0, 3).entries()) {
    for (const [action, build] of SURVEY) {
      if (action === "webQueryDeviceEs") continue;
      try {
        const body = await client.callRead(action, build(device));
        lines.push(`#${index} ${action}: ok ${describeShape(body.dat).slice(0, 500)}`);
      } catch (error) {
        lines.push(`#${index} ${action}: ${error?.message ?? "error"} (code ${error?.code ?? "-"})`);
      }
    }
  }
  return lines;
}

/**
 * The platform answers either with a flat list ({title,val,unit}) or with
 * {gts, pars:{group:[{name or par,val,unit}]}}. Accept both, keep only what is usable.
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
      if (Array.isArray(group)) for (const point of group) push(point?.name ?? point?.title ?? point?.par, point?.val, point?.unit);
    }
    // This shape states the sample time once. Without it old values would be
    // spoken as if they were current.
    if (rows.length && /\d/.test(dat.gts ?? "") && !rows.some((r) => /^timestamp$/i.test(r.title))) push("Timestamp", dat.gts, "");
  }
  return rows;
}
