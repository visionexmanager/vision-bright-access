// Passing the owner's ISP desk requests ("customer status", the summary, "reset
// MAC") to the ISP bridge, a small container on this server that holds the PI login (deploy-isp-bridge.yml).
//
// This service gets no ISP authority of its own: the caller's `x-isp-token` is
// handed on and the bridge decides. Pure, like translate.mjs; the route in
// server.mjs does the I/O. Neither the name asked about nor the answer is logged.

export const MAX_ISP_BODY_BYTES = 1024;
export const ISP_TIMEOUT_MS = 25_000;

/** The processor's path, the bridge route behind it, and how a customer may be named. */
export const ISP_ROUTES = {
  "/isp/status": { bridge: "/status", kinds: ["username", "name"] },
  "/isp/ping": { bridge: "/ping", kinds: ["username", "name"] },
  "/isp/summary": { bridge: "/summary", kinds: [] },
  "/isp/due": { bridge: "/due", kinds: [] },
  "/isp/list": { bridge: "/list", kinds: ["category"] },
  "/isp/lapsed": { bridge: "/lapsed", kinds: [] },
  "/isp/find": { bridge: "/find", kinds: ["name"] },
  "/isp/password": { bridge: "/password", kinds: ["username"] },
  "/isp/resetmac": { bridge: "/resetmac", kinds: ["username"] },
  "/isp/disconnect": { bridge: "/disconnect", kinds: ["username"] },
  "/isp/resetfup": { bridge: "/resetfup", kinds: ["username"] },
  "/isp/renewquote": { bridge: "/renewquote", kinds: ["username"] },
  "/isp/renew": { bridge: "/renew", kinds: ["username"] },
  "/isp/resetfupquote": { bridge: "/resetfupquote", kinds: ["username"] },
  "/isp/speeds": { bridge: "/speeds", kinds: ["username"] },
  "/isp/changeservicequote": { bridge: "/changeservicequote", kinds: ["username"] },
  "/isp/changeservice": { bridge: "/changeservice", kinds: ["username"] },
  "/isp/adddaysquote": { bridge: "/adddaysquote", kinds: ["username"] },
  "/isp/adddays": { bridge: "/adddays", kinds: ["username"] },
  "/isp/refillquote": { bridge: "/refillquote", kinds: ["username"] },
  "/isp/refill": { bridge: "/refill", kinds: ["username"] },
  "/isp/addonquote": { bridge: "/addonquote", kinds: ["username"] },
  "/isp/addon": { bridge: "/addon", kinds: ["username"] },
  "/isp/editquote": { bridge: "/editquote", kinds: ["username"] },
  "/isp/edit": { bridge: "/edit", kinds: ["username"] },
  "/isp/newuserplans": { bridge: "/newuserplans", kinds: ["username"] },
  "/isp/newuserquote": { bridge: "/newuserquote", kinds: ["username"] },
  "/isp/newuser": { bridge: "/newuser", kinds: ["username"] },
  "/isp/inactivequote": { bridge: "/inactivequote", kinds: ["username"] },
  "/isp/inactive": { bridge: "/inactive", kinds: ["username"] },
  "/isp/activatequote": { bridge: "/activatequote", kinds: ["username"] },
  "/isp/activate": { bridge: "/activate", kinds: ["username"] },
  "/isp/plans": { bridge: "/plans", kinds: ["username"] },
  "/isp/sessions": { bridge: "/sessions", kinds: ["username"] },
};

/** The details the desk can edit; the bridge holds the same list. */
const ISP_EDIT_FIELDS = ["name", "address", "phone", "email", "note", "password", "region", "nationality", "building"];

/** The request, or the reason it is refused. */
export function checkIspRequest(body, kinds = ISP_ROUTES["/isp/status"].kinds) {
  // A route that names no customer passes nothing on.
  if (!kinds.length) return { ok: true };
  const kind = body?.kind;
  const value = typeof body?.value === "string" ? body.value.trim() : "";
  if (!kinds.includes(kind)) return { ok: false, reason: "bad_kind" };
  if (!value || value.length > 80) return { ok: false, reason: "bad_value" };
  // A chosen plan's number, or how many days to add, when there is one.
  const out = { ok: true, kind, value };
  for (const [key, below] of [["service", 1e9], ["days", 366]]) {
    const n = body[key];
    if (n === undefined) continue;
    if (!Number.isInteger(n) || n <= 0 || n >= below) return { ok: false, reason: "bad_value" };
    out[key] = n;
  }
  // A new account's details, bounded; the bridge checks them again.
  for (const [key, most] of [["name", 80], ["password", 32], ["phone", 20], ["address", 80]]) {
    const given = body[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !given || given.length > most) return { ok: false, reason: "bad_value" };
    out[key] = given;
  }
  // One detail of a customer, and what it becomes: the bridge checks both again.
  if (body.field !== undefined) {
    if (!ISP_EDIT_FIELDS.includes(body.field)) return { ok: false, reason: "bad_value" };
    out.field = body.field;
  }
  if (body.text !== undefined) {
    if (typeof body.text !== "string" || !body.text || body.text.length > 254) return { ok: false, reason: "bad_value" };
    out.text = body.text;
  }
  return out;
}

export async function askIspBridge({ url, token, request, path = "/status", fetchImpl = fetch }) {
  const response = await fetchImpl(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-isp-token": token },
    body: JSON.stringify({ kind: request.kind, value: request.value, service: request.service, days: request.days, name: request.name, password: request.password, phone: request.phone, address: request.address, field: request.field, text: request.text }),
    signal: AbortSignal.timeout(ISP_TIMEOUT_MS),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok || !answer) return { ok: false, reason: `bridge_${response.status}` };
  return answer;
}
