// HTTP front of the skill. Accepts only requests that Amazon signed for OUR skill.
import { SkillRequestSignatureVerifier, TimestampVerifier } from "ask-sdk-express-adapter";

const MAX_BODY_BYTES = 128 * 1024;
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 60;

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * @param {{skill:{invoke:Function}, skillId:string, verifiers?:{verify:Function}[], now?:()=>number}} deps
 */
export function createHandler({ skill, skillId, verifiers, now = () => Date.now() }) {
  const checks = verifiers ?? [new SkillRequestSignatureVerifier(), new TimestampVerifier(150_000)];
  let windowStart = now();
  let count = 0;

  return async function handle(req, res) {
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/healthz") return send(res, 200, { ok: true });
    if (req.method !== "POST" || path !== "/alexa") return send(res, 404, { error: "not_found" });

    if (now() - windowStart > WINDOW_MS) {
      windowStart = now();
      count = 0;
    }
    count += 1;
    if (count > MAX_REQUESTS_PER_WINDOW) return send(res, 429, { error: "rate_limited" });

    try {
      const raw = await readBody(req);
      for (const verifier of checks) await verifier.verify(raw, req.headers);

      const envelope = JSON.parse(raw);
      const applicationId = envelope?.session?.application?.applicationId ?? envelope?.context?.System?.application?.applicationId;
      // A signed request from someone else's skill is still not ours to answer.
      if (!skillId || applicationId !== skillId) return send(res, 403, { error: "wrong_skill" });

      return send(res, 200, await skill.invoke(envelope));
    } catch (error) {
      if (error?.status === 413) return send(res, 413, { error: "too_large" });
      const verification = typeof error?.name === "string" && /Verif|Signature|Timestamp/i.test(`${error.name}${error.message}`);
      if (verification || error instanceof SyntaxError) return send(res, 400, { error: "bad_request" });
      console.error(JSON.stringify({ event: "request_error", type: error?.name ?? "Error" }));
      return send(res, 500, { error: "server_error" });
    }
  };
}

export function configFromEnv(env = process.env) {
  const missing = ["DESS_USER", "DESS_PASSWORD"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing environment: ${missing.join(", ")}`);
  return {
    username: env.DESS_USER,
    password: env.DESS_PASSWORD,
    profile: env.DESS_PROFILE || "dessmonitor_ess",
    serial: env.DESS_SN || "",
    skillId: env.ALEXA_SKILL_ID || "",
    telegramToken: env.TELEGRAM_TOKEN || "",
    telegramChatId: env.TELEGRAM_CHAT_ID || "",
    // For the estimates; zero means "not told", and the answer says so.
    batteryWh: Number(env.BATTERY_WH) || 0,
    heaterWatts: Number(env.HEATER_WATTS) || 0,
    location: env.LOCATION || "",
    panelWatts: Number(env.PANEL_WATTS) || 0,
    tuya: {
      accessId: env.TUYA_ACCESS_ID || "",
      accessSecret: env.TUYA_ACCESS_SECRET || "",
      deviceId: env.TUYA_DEVICE_ID || "",
      endpoint: env.TUYA_ENDPOINT || "",
    },
    // Up to two water heaters, each with its own switch: HEATER_1_WATTS, HEATER_1_TUYA_DEVICE, HEATER_1_OFF_URL, HEATER_1_ON_URL.
    heaters: [1, 2]
      .map((id) => ({
        id,
        watts: Number(env[`HEATER_${id}_WATTS`]) || 0,
        tuyaDevice: env[`HEATER_${id}_TUYA_DEVICE`] || "",
        offUrl: env[`HEATER_${id}_OFF_URL`] || "",
        onUrl: env[`HEATER_${id}_ON_URL`] || "",
      }))
      .filter((heater) => heater.watts > 0),
    // The washing machines and the dishwasher: PLUG_1_TUYA_DEVICE, PLUG_1_OFF_URL, PLUG_1_ON_URL, up to 3.
    plugs: [1, 2, 3].map((id) => ({
      id,
      tuyaDevice: env[`PLUG_${id}_TUYA_DEVICE`] || "",
      offUrl: env[`PLUG_${id}_OFF_URL`] || "",
      onUrl: env[`PLUG_${id}_ON_URL`] || "",
    })),
    heaterMinBattery: Number(env.HEATER_MIN_BATTERY) || 80,
    switchOffUrl: env.SWITCH_OFF_URL || "",
    switchOnUrl: env.SWITCH_ON_URL || "",
    switchHours: env.SWITCH_HOURS || "",
    callUser: env.CALL_USER || "",
    stateDir: env.STATE_DIR || "/data",
    port: Number.parseInt(env.PORT || "8787", 10),
    host: env.HOST || "127.0.0.1",
  };
}
