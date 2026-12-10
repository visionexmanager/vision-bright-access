/**
 * The container deploy-isp-bridge.yml runs. It reads the PI login from the
 * server's env file (mounted read-only) and serves POST /status, /ping, /summary,
 * /resetmac, /disconnect, /renewquote, /renew, /resetfupquote, /resetfup, /speeds, /changeservicequote, /changeservice, /adddaysquote, /adddays, /refillquote, /refill, /addonquote, /addon, /newuser (and its plans and quote), /inactive, /activate (and their quotes), /plans and
 * /sessions to the media processor on the Docker bridge address. It is never published to the
 * internet. With Telegram set, it also watches how many are connected (watch.ts).
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { charge, handleEdit, handleFind, handlePassword, handlePing, handleNewUser, handlePlans, handlePriced, handleSessions, handleSpeeds, handleStatus, handleDue, handleList, handleSummary, handleSwitch, handleWrite, quote, readOnlyClient, writeClient, type Drafts, type Edits, type Quotes } from "./bridge.js";
import { startDigest } from "./digest.js";
import { parseEnv } from "./pi-check.js";
import { startWatch, telegramSender } from "./watch.js";

const env = parseEnv(readFileSync(process.env.ISP_ENV_FILE ?? "/run/isp.env", "utf8"));
const token = process.env.ISP_BRIDGE_TOKEN ?? "";
if (!env.PI_BASE_URL || !env.PI_USERNAME || !env.PI_PASSWORD || token.length < 32) {
  console.error("isp-bridge: configuration is incomplete");
  process.exit(1);
}
const login = { baseUrl: new URL(env.PI_BASE_URL).origin, username: env.PI_USERNAME, password: env.PI_PASSWORD };
// A ping waits on the subscriber's line, so reads get longer than the default.
const reader = readOnlyClient({ ...login, timeoutMs: 20_000 });
const writer = writeClient(login);
const quotes: Quotes = new Map();
const switching = new Set<string>();
const drafts: Drafts = new Map();
const edits: Edits = new Map();
const routes = {
  "/lapsed": { handler: handleSummary, pi: reader },
  "/find": { handler: handleFind, pi: reader },
  "/password": { handler: handlePassword, pi: reader },
  "/editquote": { handler: handleEdit("quote", edits), pi: reader },
  "/edit": { handler: handleEdit("send", edits), pi: writer },
  "/newuserplans": { handler: handleNewUser("plans", drafts), pi: reader },
  "/newuserquote": { handler: handleNewUser("draft", drafts), pi: reader },
  "/newuser": { handler: handleNewUser("create", drafts), pi: writer },
  "/status": { handler: handleStatus, pi: reader },
  "/ping": { handler: handlePing, pi: reader },
  "/summary": { handler: handleSummary, pi: reader },
  "/due": { handler: handleDue, pi: reader },
  "/list": { handler: handleList, pi: reader },
  "/plans": { handler: handlePlans, pi: reader },
  "/sessions": { handler: handleSessions, pi: reader },
  "/inactivequote": { handler: handleSwitch("inactive"), pi: reader },
  "/activatequote": { handler: handleSwitch("activate"), pi: reader },
  "/inactive": { handler: handleSwitch("inactive", switching), pi: writer },
  "/activate": { handler: handleSwitch("activate", switching), pi: writer },
  "/resetmac": { handler: handleWrite("resetmac"), pi: writer },
  "/disconnect": { handler: handleWrite("disconnect"), pi: writer },
  // A quote is a POST to PI too, so it needs the writer, though it changes nothing.
  "/renewquote": { handler: handlePriced("renew", quote, quotes), pi: writer },
  "/renew": { handler: handlePriced("renew", charge, quotes), pi: writer },
  "/resetfupquote": { handler: handlePriced("resetfup", quote, quotes), pi: writer },
  "/resetfup": { handler: handlePriced("resetfup", charge, quotes), pi: writer },
  "/adddaysquote": { handler: handlePriced("adddays", quote, quotes), pi: writer },
  "/adddays": { handler: handlePriced("adddays", charge, quotes), pi: writer },
  "/refillquote": { handler: handlePriced("refill", quote, quotes), pi: writer },
  "/refill": { handler: handlePriced("refill", charge, quotes), pi: writer },
  "/addonquote": { handler: handlePriced("addon", quote, quotes), pi: writer },
  "/addon": { handler: handlePriced("addon", charge, quotes), pi: writer },
  "/speeds": { handler: handleSpeeds, pi: writer },
  "/changeservicequote": { handler: handlePriced("changeservice", quote, quotes), pi: writer },
  "/changeservice": { handler: handlePriced("changeservice", charge, quotes), pi: writer },
};

// The outage watch is off until Telegram is set. Its logs carry words, never counts.
const watchLog = (word: string) => console.log(`isp-bridge: watch ${word}`);
if (process.env.TELEGRAM_TOKEN && process.env.TELEGRAM_CHAT_ID) {
  const asked = Number(process.env.ISP_ALERT_OFFLINE);
  startWatch({
    pi: reader,
    announce: telegramSender(process.env.TELEGRAM_TOKEN, process.env.TELEGRAM_CHAT_ID),
    threshold: Number.isInteger(asked) && asked > 0 ? asked : 25,
    everyMs: 120_000,
    log: watchLog,
  });
  watchLog("on");
} else {
  watchLog("off");
}

// The owner's daily note of who ends today, asked for every quarter hour.
if (process.env.FUNCTIONS_URL) {
  startDigest({
    url: process.env.FUNCTIONS_URL,
    token,
    everyMs: 900_000,
    log: (word) => console.log(`isp-bridge: digest ${word}`),
  });
} else {
  console.log("isp-bridge: digest off");
}

createServer((req, res) => {
  const send = (code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && req.url === "/health") return send(200, { ok: true });
  const path = Object.hasOwn(routes, req.url ?? "") ? (req.url as keyof typeof routes) : null;
  if (req.method !== "POST" || !path) return send(404, { ok: false });
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
    if (raw.length > 1024) req.destroy();
  });
  req.on("end", async () => {
    const { handler, pi } = routes[path];
    const { code, answer } = await handler(pi, token, String(req.headers["x-isp-token"] ?? ""), raw);
    console.log(`isp-bridge: ${path.slice(1)} ${code} ${"reason" in answer ? answer.reason : "ok"}`);
    send(code, answer);
  });
}).listen(Number(process.env.PORT ?? 8099));
