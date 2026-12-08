/**
 * What stands behind the owner's WhatsApp ISP desk: "customer status", the
 * subscriber summary with who is about to expire, three changes ("reset MAC",
 * "disconnect", "reset FUP") and the "renewal check", which renews nothing.
 *
 * The reads are GETs of PI's own subscriber list. The client given to them is built so that nothing but the login can be anything other than
 * a GET. Reset MAC has its own client, which can send exactly one other request:
 * that operation, for one username. Nothing here logs the question or the answer.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { PiClient, type PiClientOptions } from "./providers/pi/client.js";
import { PI_CONTRACT } from "./providers/pi/contract.js";
import { mapCustomer, mapService, unwrapList, unwrapObject } from "./providers/pi/mapper.js";

export interface Subscriber {
  username: string;
  name?: string;
  status: string;
  package?: string;
  expires?: string;
  online?: boolean;
  daysLeft?: number;
  /** As PI gives it, only for a subscriber who is not connected. */
  lastSeen?: string;
  /** Only for a connected subscriber. */
  ip?: string;
  usedGb?: number;
  totalGb?: number;
  balance?: number;
}
export type Answer = { ok: true; found: number; subscriber?: Subscriber } | { ok: false; reason: string };

/** The panel's own list call, as read from its page. */
export const LIST_QUERY = { pageIndex: 1, sortField: "username", sortOrder: "asc", usersFilter: "my", status: 0 } as const;

export function readOnlyClient(o: PiClientOptions): PiClient {
  const f = o.fetchImpl ?? fetch;
  return new PiClient({
    ...o,
    fetchImpl: (url, init) => {
      if ((init?.method ?? "GET") !== "GET" && new URL(String(url)).pathname !== "/api/token/") {
        return Promise.reject(new Error("read only"));
      }
      return f(url, init);
    },
  });
}

/** PI's bulk-action route, the only operations this bridge may send, and their one body shape. */
const BULK_PATH = "/api/user/bulk/actions/";
export const WRITE_OPS = ["resetmac", "disconnect", "resetfup"] as const;
export type WriteOp = (typeof WRITE_OPS)[number];
/**
 * What the panel sends when its Renew dialog opens (seen 2026-10-28): a question,
 * not the renewal. The renewal itself ("renew") has never been seen and is not sent.
 */
const RENEW_CHECK = "renewcheck";
const SENDABLE: readonly unknown[] = [...WRITE_OPS, RENEW_CHECK];
const bulkBody = (op: unknown, username: unknown) => ({ op, ids: [{ username }] });

export function writeClient(o: PiClientOptions): PiClient {
  const f = o.fetchImpl ?? fetch;
  return new PiClient({
    ...o,
    fetchImpl: (url, init) => {
      const method = init?.method ?? "GET";
      const { pathname } = new URL(String(url));
      if (method === "GET" || (method === "POST" && pathname === "/api/token/")) return f(url, init);
      if (method === "POST" && pathname === BULK_PATH) {
        const sent = String(init?.body ?? "");
        const { op, ids } = JSON.parse(sent) as { op?: unknown; ids?: { username?: unknown }[] };
        const username = ids?.[0]?.username;
        // Byte for byte: another operation, a second id or an extra field is refused.
        const allowed = SENDABLE.includes(op);
        if (allowed && typeof username === "string" && username && sent === JSON.stringify(bulkBody(op, username))) return f(url, init);
      }
      return Promise.reject(new Error("not allowed"));
    },
  });
}

export type WriteAnswer = { ok: true; found: number; username?: string } | { ok: false; reason: string };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const text = (v: unknown, most: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, most) : undefined);

export async function lookup(pi: PiClient, kind: "username" | "name", value: string): Promise<Answer> {
  const matches = await search(pi, kind, value);
  if (matches === null) return { ok: false, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true, found: matches.length };
  const customer = mapCustomer(row)!;
  const service = mapService(row, customer.username);
  const { path: overviewPath, idParam } = PI_CONTRACT.userOverview;
  // The overview is a nicety: the answer stands without it.
  const overview = unwrapObject(await pi.get(overviewPath, { [idParam]: customer.username }).catch(() => null));
  const online = typeof overview?.online === "boolean" ? overview.online : undefined;
  return {
    ok: true,
    found: 1,
    subscriber: {
      username: customer.username,
      name: customer.fullName,
      status: service.status,
      package: service.package,
      expires: service.expirationDate?.slice(0, 10),
      online,
      daysLeft: num(overview?.expires_in_days),
      lastSeen: online === false ? text(overview?.last_seen, 16) : undefined,
      ip: online === true ? text(overview?.current_ip, 45) : undefined,
      usedGb: num(overview?.quota_used_gb),
      totalGb: num(overview?.quota_total_gb),
      balance: num(overview?.balance),
    },
  };
}

/** The subscribers in the owner's own list that match, or null when PI gave no list. */
async function search(pi: PiClient, kind: "username" | "name", value: string) {
  const { path, searchParam, sizeParam } = PI_CONTRACT.usersList;
  // The panel searches by username only, so a name is matched here over the whole list.
  const body = await pi.get(path, { ...LIST_QUERY, ...(kind === "username" ? { [searchParam]: value, [sizeParam]: 100 } : { [sizeParam]: 5000 }) });
  if (body === null) return null;
  const wanted = value.toLowerCase();
  return unwrapList(body).filter((row) => {
    const customer = mapCustomer(row);
    if (!customer) return false;
    return kind === "username" ? customer.username.toLowerCase() === wanted : (customer.fullName ?? "").toLowerCase().includes(wanted);
  });
}

/**
 * One change to one subscriber. The username must be in the owner's own list,
 * exactly, and what is sent is PI's spelling of it, not what was typed.
 */
export async function bulkAction(pi: PiClient, op: WriteOp, value: string): Promise<WriteAnswer> {
  const matches = await search(pi, "username", value);
  if (matches === null) return { ok: false, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true, found: matches.length };
  const { username } = mapCustomer(row)!;
  const reply = await pi.request("POST", BULK_PATH, { body: bulkBody(op, username) });
  // Nothing readable back (a 404 reads as null) or an explicit refusal is not a success.
  if (reply === null || (reply as { success?: unknown }).success === false) return { ok: false, reason: "pi_refused" };
  return { ok: true, found: 1, username };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

export type PingAnswer = { ok: true; found: number; username?: string; lines?: string[] } | { ok: false; reason: string };

/** The panel's own Ping button: a GET, so the read-only client can send it. */
const PING_PATH = "/api/user/ping/";
const SECRET_KEY = /pass|secret|token|auth|cookie|key/i;
const PING_LINES = 20;

/**
 * Whatever PI answered, as short lines for the owner to read. Its fields have not
 * been observed, so nothing is interpreted; anything named like a secret is left out.
 */
export function pingLines(reply: unknown): string[] {
  const lines: string[] = [];
  const walk = (value: unknown, label: string, depth: number) => {
    if (depth > 3 || value === null || value === undefined) return;
    if (typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        if (!SECRET_KEY.test(k)) walk(v, Array.isArray(value) ? label : k, depth + 1);
      }
      return;
    }
    for (const line of String(value).split(/\r?\n/)) {
      if (line.trim() && lines.length < PING_LINES) lines.push(`${label ? `${label}: ` : ""}${line.trim()}`.slice(0, 200));
    }
  };
  const wrapped = reply as { body?: unknown; message?: unknown } | null;
  walk(wrapped && typeof wrapped === "object" && "body" in wrapped ? wrapped.body : reply, "", 0);
  if (!lines.length) walk(wrapped?.message, "", 0);
  return lines;
}

export async function ping(pi: PiClient, kind: "username" | "name", value: string): Promise<PingAnswer> {
  const matches = await search(pi, kind, value);
  if (matches === null) return { ok: false, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true, found: matches.length };
  const { username } = mapCustomer(row)!;
  const reply = await pi.get(PING_PATH, { username });
  if (reply === null || (reply as { success?: unknown }).success === false) return { ok: false, reason: "pi_refused" };
  return { ok: true, found: 1, username, lines: pingLines(reply) };
}

/** PI's answer about renewing one subscriber, as lines for the owner. Nothing is renewed. */
export async function renewCheck(pi: PiClient, value: string): Promise<PingAnswer> {
  const matches = await search(pi, "username", value);
  if (matches === null) return { ok: false, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true, found: matches.length };
  const { username } = mapCustomer(row)!;
  const reply = (await pi.request("POST", BULK_PATH, { body: bulkBody(RENEW_CHECK, username) })) as { success?: unknown; message?: unknown } | null;
  if (reply === null) return { ok: false, reason: "pi_refused" };
  // A refusal is an answer too (not enough balance, say): its message is what to read.
  return { ok: true, found: 1, username, lines: pingLines(reply.success === false ? { body: reply.message } : reply) };
}

export interface Plan {
  name: string;
  price?: string;
}
export interface Session {
  start: string;
  duration?: string;
  total?: string;
}
export type PlansAnswer = { ok: true; found: number; username?: string; plans?: Plan[] } | { ok: false; reason: string };
export type SessionsAnswer = { ok: true; found: number; username?: string; sessions?: Session[] } | { ok: false; reason: string };

const PLANS_PATH = "/api/user/services/";
const SESSIONS_PATH = "/api/sessions/list";

/** One GET about one subscriber of the owner's, by exact username. */
async function about<A extends object>(pi: PiClient, value: string, path: string, take: (reply: unknown) => A) {
  const matches = await search(pi, "username", value);
  if (matches === null) return { ok: false as const, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true as const, found: matches.length };
  const { username } = mapCustomer(row)!;
  const reply = await pi.get(path, { username });
  if (reply === null || (reply as { success?: unknown }).success === false) return { ok: false as const, reason: "pi_refused" };
  return { ok: true as const, found: 1, username, ...take(reply) };
}

/** The plans PI offers this subscriber, with its prices. */
export function plans(pi: PiClient, value: string): Promise<PlansAnswer> {
  return about(pi, value, PLANS_PATH, (reply) => ({
    plans: unwrapList(reply)
      .map((p) => ({ name: text(p.shortname, 60) ?? "", price: text(p.price, 20) }))
      .filter((p) => p.name)
      .slice(0, 30),
  }));
}

/** The subscriber's last five connections, newest first. */
export function sessions(pi: PiClient, value: string): Promise<SessionsAnswer> {
  return about(pi, value, SESSIONS_PATH, (reply) => ({
    sessions: unwrapList(reply)
      .map((s) => ({ start: text(s.starttime, 16) ?? "", duration: text(s.sessiontime, 20), total: text(s.total, 20) }))
      .filter((s) => s.start)
      .sort((a, b) => b.start.localeCompare(a.start))
      .slice(0, 5),
  }));
}

export interface Expiring {
  username: string;
  name?: string;
  /** Whole days from today in Lebanon: 0 is today. */
  days: number;
}
export type Summary =
  | {
      ok: true;
      total: number;
      /** The panel's own two numbers; absent when it would not give them. */
      online?: number;
      offline?: number;
      active: number;
      expired: number;
      suspended: number;
      cancelled: number;
      expiringTotal: number;
      expiring: Expiring[];
      /** PI returned fewer rows than it says it holds, so the counts are low. */
      partial: boolean;
      /** The reseller's own balance, absent when the panel would not give it. */
      money?: number;
      currency?: string;
    }
  | { ok: false; reason: string };

export const EXPIRING_DAYS = 3;
const MONEY_PATH = "/api/getmoney";
const EXPIRING_LIMIT = 40;
const DAY_MS = 86_400_000;

/** Every subscriber in the owner's own list, counted, and those who expire from today on. */
export async function summary(pi: PiClient, now: Date = new Date()): Promise<Summary> {
  const { path, sizeParam } = PI_CONTRACT.usersList;
  const body = await pi.get(path, { ...LIST_QUERY, [sizeParam]: 5000 });
  const rows = unwrapList(body);
  if (body === null || !rows.length) return { ok: false, reason: "unavailable" };
  const today = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(now));
  const counts = { ACTIVE: 0, EXPIRED: 0, SUSPENDED: 0, TERMINATED: 0, UNKNOWN: 0 };
  const expiring: Expiring[] = [];
  let total = 0;
  for (const row of rows) {
    const customer = mapCustomer(row);
    if (!customer) continue;
    total += 1;
    counts[customer.status] += 1;
    const days = (Date.parse(String(row.expire_datetime ?? "").slice(0, 10)) - today) / DAY_MS;
    if ((customer.status === "ACTIVE" || customer.status === "EXPIRED") && days >= 0 && days <= EXPIRING_DAYS) {
      expiring.push({ username: customer.username, name: customer.fullName, days });
    }
  }
  expiring.sort((a, b) => a.days - b.days || a.username.localeCompare(b.username));
  const held = Number(unwrapObject(body)?.itemscount);
  // A nicety beside the list: the answer stands without it.
  const stats = unwrapObject(await pi.get(PI_CONTRACT.stats.path).catch(() => null));
  const wallet = unwrapObject(await pi.get(MONEY_PATH).catch(() => null));
  return {
    ok: true,
    total,
    online: num(stats?.online_count),
    offline: num(stats?.offline_count),
    money: num(wallet?.money),
    currency: text(wallet?.currency, 8),
    active: counts.ACTIVE,
    expired: counts.EXPIRED,
    suspended: counts.SUSPENDED,
    cancelled: counts.TERMINATED,
    expiringTotal: expiring.length,
    expiring: expiring.slice(0, EXPIRING_LIMIT),
    partial: Number.isFinite(held) && held > rows.length,
  };
}

type Handled<A> = { code: number; answer: A | { ok: false; reason: string } };

const tokenMatches = (expected: string, offered: string) => !!expected && timingSafeEqual(digest(expected), digest(offered));

/** POST /summary: no question to ask, so only the token. */
export async function handleSummary(pi: PiClient, expectedToken: string, offeredToken: string): Promise<Handled<Summary>> {
  if (!tokenMatches(expectedToken, offeredToken)) return { code: 401, answer: { ok: false, reason: "unauthorised" } };
  try {
    return { code: 200, answer: await summary(pi) };
  } catch {
    return { code: 200, answer: { ok: false, reason: "pi_failed" } };
  }
}

/** The token check and the bounds the routes that name a customer share. */
async function handle<A>(
  expectedToken: string,
  offeredToken: string,
  rawBody: string,
  kinds: readonly string[],
  run: (kind: "username" | "name", value: string) => Promise<A>,
): Promise<Handled<A>> {
  if (!tokenMatches(expectedToken, offeredToken)) {
    return { code: 401, answer: { ok: false, reason: "unauthorised" } };
  }
  let body: { kind?: unknown; value?: unknown };
  try {
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return { code: 400, answer: { ok: false, reason: "bad_json" } };
  }
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if (typeof body.kind !== "string" || !kinds.includes(body.kind) || !value || value.length > 80) {
    return { code: 422, answer: { ok: false, reason: "bad_request" } };
  }
  try {
    return { code: 200, answer: await run(body.kind as "username" | "name", value) };
  } catch {
    // The reason can carry an address or a response, so it stays here.
    return { code: 200, answer: { ok: false, reason: "pi_failed" } };
  }
}

/** POST /status, as a plain function so it is testable without a socket. */
export function handleStatus(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<Answer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username", "name"], (kind, value) => lookup(pi, kind, value));
}

/** POST /resetmac, /disconnect, /resetfup. By username only: a name can fit more than the person meant. */
export const handleWrite =
  (op: WriteOp) =>
  (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<WriteAnswer>> =>
    handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => bulkAction(pi, op, value));

/** POST /renewcheck. */
export function handleRenewCheck(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PingAnswer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => renewCheck(pi, value));
}

/** POST /plans. */
export function handlePlans(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PlansAnswer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => plans(pi, value));
}

/** POST /sessions. */
export function handleSessions(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<SessionsAnswer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => sessions(pi, value));
}

/** POST /ping. */
export function handlePing(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PingAnswer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username", "name"], (kind, value) => ping(pi, kind, value));
}
