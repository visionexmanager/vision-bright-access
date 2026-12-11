// The same switch, spoken to directly: a Smart Life switch is a Tuya device, so
// Tuya's cloud API can turn it on and off with no Alexa routine in between.
// Nothing here logs a key, a device id or a reply, only Tuya's numeric code.
import { createHash, createHmac } from "node:crypto";

const DEFAULT_ENDPOINT = "https://openapi.tuyaeu.com"; // Central Europe
const TIMEOUT_MS = 10_000;
const SPARE_MS = 60_000;
// A breaker calls it "switch", a plug-like switch "switch_1".
const SWITCH_CODES = ["switch", "switch_1"];

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Tuya's signature: the id, the token if there is one, the time, then the request. */
export function sign({ accessId, accessSecret, token = "", time, method, path, body = "" }) {
  const request = [method, sha256(body), "", path].join("\n");
  return createHmac("sha256", accessSecret).update(`${accessId}${token}${time}${request}`).digest("hex").toUpperCase();
}

/**
 * @param {{accessId?:string, accessSecret?:string, deviceId?:string, endpoint?:string,
 *          fetchImpl?:typeof fetch, now?:()=>number, log?:(event:object)=>void}} [options]
 * @returns {null|{send:(action:"on"|"off")=>Promise<boolean>, check:()=>Promise<boolean>}} null until all three keys are set
 */
export function tuyaSwitch({ accessId, accessSecret, deviceId, endpoint, fetchImpl = fetch, now = () => Date.now(), log = () => {} } = {}) {
  if (!accessId || !accessSecret || !deviceId) return null;
  const base = /^https:\/\/\S+$/.test(endpoint ?? "") ? endpoint.replace(/\/+$/, "") : DEFAULT_ENDPOINT;
  const device = `/v1.0/iot-03/devices/${encodeURIComponent(deviceId)}`;
  let token = null;

  async function call(method, path, body, accessToken = "") {
    const time = String(now());
    const response = await fetchImpl(`${base}${path}`, {
      method,
      body,
      headers: {
        client_id: accessId,
        sign: sign({ accessId, accessSecret, token: accessToken, time, method, path, body }),
        sign_method: "HMAC-SHA256",
        t: time,
        ...(accessToken && { access_token: accessToken }),
        ...(body && { "content-type": "application/json" }),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const reply = await response.json();
    if (!reply?.success) throw Object.assign(new Error("refused"), { code: reply?.code ?? response.status });
    return reply.result;
  }

  async function business(method, path, body) {
    if (!token || now() >= token.until) {
      const result = await call("GET", "/v1.0/token?grant_type=1");
      token = { value: result.access_token, until: now() + result.expire_time * 1000 - SPARE_MS };
    }
    return call(method, path, body, token.value);
  }

  /** The name this device gives its switch, read from its own state. */
  async function switchCode() {
    const status = await business("GET", `${device}/status`);
    const code = SWITCH_CODES.find((name) => status.some((item) => item.code === name && typeof item.value === "boolean"));
    if (!code) throw Object.assign(new Error("no switch"), { code: "no_switch" });
    return code;
  }

  async function attempt(work) {
    try {
      return await work();
    } catch (error) {
      token = null; // a stale token is asked for again next time
      log({ event: "switch_cloud_failed", code: error?.code ?? "unreachable" });
      return false;
    }
  }

  return {
    send: (action) =>
      attempt(async () => {
        const commands = [{ code: await switchCode(), value: action === "on" }];
        return (await business("POST", `${device}/commands`, JSON.stringify({ commands }))) === true;
      }),
    /** Reads only: proves the keys and the device before anything is switched. */
    check: () => attempt(async () => Boolean(await switchCode())),
  };
}
