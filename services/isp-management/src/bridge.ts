/**
 * What stands behind the owner's WhatsApp ISP desk: "customer status", the
 * subscriber summary with who is about to expire, two free changes ("reset MAC",
 * "disconnect") and two that PI charges for ("renew", "reset FUP"), which go
 * through only after their price has been quoted.
 *
 * The reads are GETs of PI's own subscriber list. The client given to them is built so that nothing but the login can be anything other than
 * a GET. Reset MAC has its own client, which can send exactly one other request:
 * that operation, for one username. Nothing here logs the question or the answer.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { PiClient, type PiClientOptions } from "./providers/pi/client.js";
import { PI_CONTRACT } from "./providers/pi/contract.js";
import { mapCustomer, mapService, unwrapList, unwrapObject } from "./providers/pi/mapper.js";
import { cleanEditValue, currentValue, differingKeys, editBody, editBodyKey, isEditBody, isEditField, readRecord, type EditField, type PiRecord } from "./edit.js";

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
export const WRITE_OPS = ["resetmac", "disconnect"] as const;
export type WriteOp = (typeof WRITE_OPS)[number];
/** The changes PI charges for. Before each, the panel asks what it costs (changes nothing). */
export type PricedOp = "renew" | "resetfup" | "changeservice" | "adddays" | ExtraOp;
/** Bought from a list PI prices per account: extra quota, or an add-on. */
export type ExtraOp = "refill" | "addon";
const isExtra = (op: PricedOp): op is ExtraOp => op === "refill" || op === "addon";
/** Every operation whose body is `ids: [{ username }]`; renew and the speed change have their own. */
const BY_NAME: readonly unknown[] = [...WRITE_OPS, "resetfup", "renewcheck", "checkresetfup", "inactive"];
const bulkBody = (op: unknown, username: unknown) => ({ op, ids: [{ username }] });
const renewBody = (username: unknown, service: unknown) => ({ op: "renew", ids: [{ username, service }] });
// As the panel sends them: the question carries the plan as text, the change as a number.
const changeCheckBody = (username: unknown, service: unknown) => ({ op: "checkchangeservice", username, service });
const changeBody = (username: unknown, service: unknown) => ({ op: "changeservice", data: { username, service } });
// The panel's form for a list of accounts, here a list of one: its answer is the known one.
const daysBody = (op: "checkadddays" | "adddays", username: unknown, days: unknown) => ({ op, ids: [{ username, days }] });
const refillBody = (username: unknown, period: unknown) => ({ op: "refill", data: { username, period } });
const addonBody = (username: unknown, period: unknown, auto_renew: unknown) => ({ op: "addon", data: { username, period, auto_renew } });
export const isDays = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 365;
const isServiceId = (v: unknown) => (typeof v === "number" && Number.isInteger(v)) || (typeof v === "string" && /^\d{1,9}$/.test(v));

/** The panel's "add user": its required fields, and the defaults its form sends. */
const NEW_USER_PATH = "/api/user/";
const NEW_USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const PASSWORD = /^[!-~]{4,32}$/;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;
/** Both may be left empty, as in the panel's form. */
const isContact = (phone: unknown, address: unknown) =>
  typeof phone === "string" && (phone === "" || PHONE.test(phone)) && typeof address === "string" && address.length <= 80;
const newUserBody = (username: unknown, password: unknown, name: unknown, service: unknown, phone: unknown, address: unknown) => ({
  username,
  password,
  "confirm-password": password,
  name,
  service,
  phone,
  address,
  "due-date": "1",
  email: "",
  landline: "",
  line_type: "",
  line_id: "",
});
const isUserFields = (username: unknown, password: unknown, name: unknown) =>
  typeof username === "string" && NEW_USERNAME.test(username) && typeof password === "string" && PASSWORD.test(password) &&
  typeof name === "string" && name.length >= 2 && name.length <= 80;

export function writeClient(o: PiClientOptions): PiClient {
  const f = o.fetchImpl ?? fetch;
  return new PiClient({
    ...o,
    fetchImpl: (url, init) => {
      const method = init?.method ?? "GET";
      const { pathname } = new URL(String(url));
      if (method === "GET" || (method === "POST" && pathname === "/api/token/")) return f(url, init);
      if (method === "POST" && pathname === NEW_USER_PATH) {
        const sent = String(init?.body ?? "");
        const u = JSON.parse(sent) as { username?: unknown; password?: unknown; name?: unknown; service?: unknown; phone?: unknown; address?: unknown };
        const exact = JSON.stringify(newUserBody(u.username, u.password, u.name, u.service, u.phone, u.address));
        const sound = isUserFields(u.username, u.password, u.name) && isContact(u.phone, u.address);
        if (sound && typeof u.service === "number" && isServiceId(u.service) && sent === exact) {
          return f(url, init);
        }
      }
      // The panel's own save of one subscriber: the whole form, as it sends it. Any other body is refused.
      if (method === "PUT" && pathname === NEW_USER_PATH) {
        const sent = String(init?.body ?? "");
        const body = JSON.parse(sent) as unknown;
        if (isEditBody(body) && sent === JSON.stringify(body)) return f(url, init);
      }
      if (method === "POST" && pathname === BULK_PATH) {
        const sent = String(init?.body ?? "");
        type One = { username?: unknown; service?: unknown; days?: unknown; period?: unknown; auto_renew?: unknown };
        const asked = JSON.parse(sent) as One & { op?: unknown; ids?: One[]; data?: One };
        const { op } = asked;
        const named = op === "changeservice" || op === "refill" || op === "addon";
        const one = (op === "checkchangeservice" ? asked : named ? asked.data : asked.ids?.[0]) ?? {};
        const { username, service, days, period, auto_renew } = one as One;
        const isItem = typeof period === "number" && isServiceId(period);
        // Byte for byte: another operation, a second id or an extra field is refused.
        const expected =
          op === "renew"
            ? isServiceId(service) && renewBody(username, service)
            : op === "checkchangeservice"
              ? typeof service === "string" && isServiceId(service) && changeCheckBody(username, service)
              : op === "changeservice"
                ? typeof service === "number" && isServiceId(service) && changeBody(username, service)
                : op === "checkadddays" || op === "adddays"
                  ? isDays(days) && daysBody(op, username, days)
                  : op === "refill"
                    ? isItem && refillBody(username, period)
                    : op === "addon"
                      ? isItem && typeof auto_renew === "boolean" && addonBody(username, period, auto_renew)
                      : BY_NAME.includes(op) && bulkBody(op, username);
        if (expected && typeof username === "string" && username && sent === JSON.stringify(expected)) return f(url, init);
      }
      return Promise.reject(new Error("not allowed"));
    },
  });
}

export type WriteAnswer = ({ ok: true; found: number } & Partial<Who>) | { ok: false; reason: string };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const text = (v: unknown, most: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, most) : undefined);

/** PI's two spellings of one subscriber: the username, and the name beside it on the panel. */
type Who = { username: string; name?: string };
function whoIs(row: Parameters<typeof mapCustomer>[0]): Who {
  const { username, fullName } = mapCustomer(row)!;
  return { username, name: fullName };
}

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
      status: row.status === "grey" ? "SUSPENDED" : service.status,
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
  const who = whoIs(row);
  const reply = await pi.request("POST", BULK_PATH, { body: bulkBody(op, who.username) });
  // Nothing readable back (a 404 reads as null) or an explicit refusal is not a success.
  if (reply === null || (reply as { success?: unknown }).success === false) return { ok: false, reason: "pi_refused" };
  return { ok: true, found: 1, ...who };
}

/** PI's one "inactive" request is a toggle, so the desk's two actions read the state before and after it. */
export type SwitchOp = "inactive" | "activate";

/** Whether PI's own "Inactive" filter lists this username, or null when it gave no list. */
async function isSuspended(pi: PiClient, username: string) {
  const { path, searchParam, sizeParam } = PI_CONTRACT.usersList;
  const body = await pi.get(path, { ...LIST_QUERY, status: 4, [searchParam]: username, [sizeParam]: 100 });
  if (body === null) return null;
  return unwrapList(body).some((row) => mapCustomer(row)?.username.toLowerCase() === username.toLowerCase());
}

/** Who would be switched, if the account is not already where the action would leave it. */
export async function switchPreview(pi: PiClient, op: SwitchOp, value: string): Promise<WriteAnswer> {
  const matches = await search(pi, "username", value);
  if (matches === null) return { ok: false, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true, found: matches.length };
  const who = whoIs(row);
  const suspended = await isSuspended(pi, who.username);
  if (suspended === null) return { ok: false, reason: "unavailable" };
  if (suspended === (op === "inactive")) return { ok: false, reason: "already" };
  return { ok: true, found: 1, ...who };
}

/** One switch per username at a time: a second toggle would undo the first. */
export async function switchAccount(pi: PiClient, busy: Set<string>, op: SwitchOp, value: string): Promise<WriteAnswer> {
  const key = value.toLowerCase();
  if (busy.has(key)) return { ok: false, reason: "busy" };
  busy.add(key);
  try {
    const before = await switchPreview(pi, op, value);
    if (!before.ok || before.found !== 1 || !before.username) return before;
    let reply: unknown;
    try {
      reply = await pi.request("POST", BULK_PATH, { body: bulkBody("inactive", before.username) });
    } catch {
      return { ok: false, reason: "unsure" };
    }
    if ((reply as { success?: unknown } | null)?.success === false) return { ok: false, reason: "pi_refused" };
    // The account's state is the answer, not PI's reply.
    const after = await isSuspended(pi, before.username).catch(() => null);
    return after === (op === "inactive") ? before : { ok: false, reason: "unsure" };
  } finally {
    busy.delete(key);
  }
}

/** A new account waiting for the confirm. In memory only: the password is written nowhere. */
export type Drafts = Map<string, { password: string; name: string; phone: string; address: string; service: number; plan: string; total: number; at: number }>;

/**
 * The owner's plans, as PI lists them for one of their running accounts: the
 * add-user form's own request answered with none.
 */
async function ownPlans(pi: PiClient): Promise<PlanRow[] | null> {
  const { path, sizeParam } = PI_CONTRACT.usersList;
  const body = await pi.get(path, { ...LIST_QUERY, [sizeParam]: 100 });
  const running = unwrapList(body).find((row) => row.status === "green" || row.status === "red");
  if (!running) return null;
  const reply = await pi.get(PLANS_PATH, { username: whoIs(running).username });
  return reply === null ? null : (unwrapList(reply) as PlanRow[]);
}

/** The plans a new account can have, if the username is free. */
export async function newUserPlans(pi: PiClient, value: string): Promise<PricedAnswer> {
  if (!NEW_USERNAME.test(value)) return { ok: false, reason: "bad_user" };
  const matches = await search(pi, "username", value);
  if (matches === null) return { ok: false, reason: "unavailable" };
  if (matches.length) return { ok: false, reason: "taken" };
  const services = await ownPlans(pi);
  if (services === null) return { ok: false, reason: "unavailable" };
  return { ok: true, found: 1, username: value, mode: "n", speeds: speedsFrom(services) };
}

export interface NewUser {
  name?: unknown;
  password?: unknown;
  service?: number;
  phone?: unknown;
  address?: unknown;
}

/** Holds a new account until the confirm, and says what it would be. Sends PI nothing. */
export async function newUserDraft(pi: PiClient, drafts: Drafts, value: string, asked: NewUser, now = Date.now()): Promise<PricedAnswer> {
  const key = value.toLowerCase();
  drafts.delete(key);
  const { name, password, service, phone = "", address = "" } = asked;
  if (!isUserFields(value, password, name) || !isContact(phone, address)) return { ok: false, reason: "bad_user" };
  const open = await newUserPlans(pi, value);
  if (!open.ok) return open;
  const plan = open.speeds?.find((p) => p.id === service);
  const total = Number(plan?.price);
  if (!plan || !Number.isFinite(total)) return { ok: false, reason: "bad_service" };
  // Drafts nobody confirmed are dropped, password and all.
  for (const [other, draft] of drafts) if (now - draft.at > QUOTE_MINUTES * 60_000) drafts.delete(other);
  const contact = { phone: phone as string, address: address as string };
  drafts.set(key, { password: password as string, name: name as string, ...contact, service: plan.id, plan: plan.name, total, at: now });
  const wallet = unwrapObject(await pi.get(MONEY_PATH).catch(() => null));
  const shown = { username: value, name: name as string, phone: contact.phone || undefined, address: contact.address || undefined };
  return { ok: true, found: 1, ...shown, plan: plan.name, total, currency: text(wallet?.currency, 8), balance: num(wallet?.money) };
}

/** Creates the drafted account, once. It is done only when the account is then in the list. */
export async function createUser(pi: PiClient, drafts: Drafts, value: string, now = Date.now()): Promise<PricedAnswer> {
  const key = value.toLowerCase();
  const draft = drafts.get(key);
  // Spent here, with no await in between, so a second confirm finds nothing.
  drafts.delete(key);
  if (!draft || now - draft.at > QUOTE_MINUTES * 60_000) return { ok: false, reason: "quote_expired" };
  const open = await newUserPlans(pi, value);
  if (!open.ok) return open;
  if (Number(open.speeds?.find((p) => p.id === draft.service)?.price) !== draft.total) return { ok: false, reason: "price_changed" };
  let reply: Reply = null;
  try {
    const body = newUserBody(value, draft.password, draft.name, draft.service, draft.phone, draft.address);
    reply = (await pi.request("POST", NEW_USER_PATH, { body })) as Reply;
  } catch (error) {
    // A 4xx is PI saying no. Anything else may have gone through.
    if (/-> 4\d\d$/.test((error as Error).message)) return { ok: false, reason: "pi_refused" };
  }
  if (reply?.success === false) return refused(reply.message);
  const after = await search(pi, "username", value).catch(() => null);
  if (!after?.length) return { ok: false, reason: "unsure" };
  return { ok: true, found: 1, username: value, name: draft.name, plan: draft.plan, total: draft.total };
}

/** A change to one detail, held until the confirm. In memory only: a password may be in it. */
export type Edits = Map<string, { field: EditField; value: string; print: string; at: number }>;
export type EditAnswer = ({ ok: true; found: number; field?: EditField; before?: string; after?: string } & Partial<Who>) | { ok: false; reason: string; message?: string };

const printOf = (body: Record<string, unknown>) => createHash("sha256").update(JSON.stringify(body)).digest("hex");
const EDIT_USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;

/** The subscriber's record as PI's own edit page loads it. Null: no answer. "gone": no such account. */
async function recordOf(pi: PiClient, username: string): Promise<PiRecord | null | "gone"> {
  const record = readRecord(await pi.get(NEW_USER_PATH, { username }));
  if (!record) return null;
  return String(record.info.username ?? "").toLowerCase() === username.toLowerCase() ? record : "gone";
}

const whoOfRecord = (record: PiRecord): Who => ({ username: String(record.info.username), name: text(record.info.shortname, 80) });

/** What would change, and nothing sent: held for the confirm. The password is never in the answer. */
export async function editQuote(
  pi: PiClient,
  edits: Edits,
  username: string,
  asked: { field?: unknown; text?: unknown },
  now = Date.now(),
): Promise<EditAnswer> {
  const key = username.toLowerCase();
  edits.delete(key);
  if (!EDIT_USERNAME.test(username) || !isEditField(asked.field)) return { ok: false, reason: "bad_user" };
  const field = asked.field;
  const value = cleanEditValue(field, asked.text);
  if (value === null) return { ok: false, reason: "bad_value" };
  const record = await recordOf(pi, username);
  if (record === null) return { ok: false, reason: "unavailable" };
  if (record === "gone") return { ok: true, found: 0 };
  const unchanged = editBody(record);
  const changed = editBody(record, field, value);
  // Only the one key may differ, and the record must be one the panel's form would accept.
  if (!unchanged || !changed) return { ok: false, reason: "unsupported_shape" };
  const current = currentValue(record, field);
  if (current === value) return { ok: false, reason: "unchanged" };
  const differs = differingKeys(unchanged, changed);
  if (differs.length !== 1 || differs[0] !== editBodyKey(field)) return { ok: false, reason: "unsupported_shape" };
  // Drafts nobody confirmed are dropped, password and all.
  for (const [other, draft] of edits) if (now - draft.at > QUOTE_MINUTES * 60_000) edits.delete(other);
  edits.set(key, { field, value, print: printOf(unchanged), at: now });
  const shown = field === "password" ? {} : { before: current, after: value };
  return { ok: true, found: 1, ...whoOfRecord(record), field, ...shown };
}

/**
 * Saves the drafted change, once, and says so only when the record then holds exactly what was sent.
 * Anything that moved since the quote, or does not read back the same, is not called done.
 */
export async function editSend(pi: PiClient, edits: Edits, username: string, now = Date.now()): Promise<EditAnswer> {
  const key = username.toLowerCase();
  const draft = edits.get(key);
  // Spent here, with no await in between, so a second confirm finds nothing.
  edits.delete(key);
  if (!draft || now - draft.at > QUOTE_MINUTES * 60_000) return { ok: false, reason: "quote_expired" };
  const record = await recordOf(pi, username);
  if (record === null) return { ok: false, reason: "unavailable" };
  if (record === "gone") return { ok: true, found: 0 };
  const unchanged = editBody(record);
  const body = editBody(record, draft.field, draft.value);
  if (!unchanged || !body || printOf(unchanged) !== draft.print) return { ok: false, reason: "record_changed" };
  const differs = differingKeys(unchanged, body);
  if (differs.length !== 1 || differs[0] !== editBodyKey(draft.field)) return { ok: false, reason: "unsupported_shape" };
  let reply: Reply = null;
  try {
    reply = (await pi.request("PUT", NEW_USER_PATH, { body })) as Reply;
  } catch (error) {
    // A 4xx is PI saying no. Anything else may have gone through.
    if (/-> 4\d\d$/.test((error as Error).message)) return { ok: false, reason: "pi_refused" };
  }
  if (reply?.success === false) return refused(reply.message);
  const after = await recordOf(pi, username).catch(() => null);
  const saved = after && after !== "gone" ? editBody(after) : null;
  if (!saved || JSON.stringify(saved) !== JSON.stringify(body)) return { ok: false, reason: "unsure" };
  const shown = draft.field === "password" ? {} : { after: draft.value };
  return { ok: true, found: 1, ...whoOfRecord(after as PiRecord), field: draft.field, ...shown };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

export type PingAnswer = ({ ok: true; found: number; lines?: string[] } & Partial<Who>) | { ok: false; reason: string };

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
  const who = whoIs(row);
  const reply = await pi.get(PING_PATH, { username: who.username });
  if (reply === null || (reply as { success?: unknown }).success === false) return { ok: false, reason: "pi_refused" };
  return { ok: true, found: 1, ...who, lines: pingLines(reply) };
}

export interface Speed {
  id: number;
  name: string;
  price?: string;
}
/** "r": the plan is chosen as part of renewing. "c": the plan of a running account is changed. "n": a new account's. */
export type SpeedMode = "r" | "c" | "n" | "f" | "a";

export type PricedAnswer =
  | ({
      ok: true;
      found: number;
      total?: number;
      plan?: string;
      currency?: string;
      balance?: number;
      mode?: SpeedMode;
      speeds?: Speed[];
      days?: number;
      /** A new account's. */
      phone?: string;
      address?: string;
      /** When the account ends: now on a quote, after the change on a charge. */
      expires?: string;
    } & Partial<Who>)
  | { ok: false; reason: string; message?: string };

/** What was quoted, waiting for the owner's confirm. In memory only: a restart forgets it. */
export type Quotes = Map<string, { print: string; at: number; choice?: number }>;
export const QUOTE_MINUTES = 10;

interface Row {
  username?: unknown;
  success?: unknown;
  msg?: unknown;
  price?: unknown;
  freetime_price?: unknown;
  static_price?: unknown;
  addon_price?: unknown;
  service_id?: unknown;
  services?: unknown;
  servicename?: unknown;
}
type Reply = { success?: unknown; message?: unknown; body?: unknown } | null;

/** PI answers per subscriber, as `body` or `body.data`. */
function rowFor(reply: Reply, username: string): Row | undefined {
  const body = reply?.body as { data?: unknown } | unknown[] | undefined;
  const list = Array.isArray(body) ? body : body?.data;
  const wanted = username.toLowerCase();
  return (Array.isArray(list) ? (list as Row[]) : []).find((r) => String(r?.username).toLowerCase() === wanted);
}

const refused = (message: unknown) => ({ ok: false as const, reason: "pi_refused", message: text(message, 200) });
const money = (v: unknown) => (v === undefined || v === null || v === "" ? 0 : Number(v));

/** The renewal question's row for this subscriber, or PI's refusal. */
async function check(pi: PiClient, op: "renewcheck" | "checkresetfup", username: string) {
  const reply = (await pi.request("POST", BULK_PATH, { body: bulkBody(op, username) })) as Reply;
  const row = rowFor(reply, username);
  if (!reply || reply.success === false || !row) return { no: refused(reply?.message) };
  if (row.success === false) return { no: refused(row.msg) };
  return { row };
}

interface PlanRow {
  service_id?: unknown;
  shortname?: unknown;
  price?: unknown;
  freetime_price?: unknown;
}

const PLANS_PATH = "/api/user/services/";

/** Plan rows as choices; one without a number or a name cannot be chosen. */
function speedsFrom(rows: PlanRow[]): Speed[] {
  return rows
    .filter((p) => isServiceId(p?.service_id) && text(p.shortname, 60))
    .map((p) => ({ id: Number(p.service_id), name: text(p.shortname, 60)!, price: text(String(p.price ?? ""), 20) }))
    .slice(0, 60);
}

/**
 * The plans this subscriber can be moved to. PI offers them inside the renewal
 * itself once an account has expired; a running account changes plan on its own.
 */
async function choices(pi: PiClient, username: string) {
  const asked = await check(pi, "renewcheck", username);
  if (!asked.row) return asked.no;
  const offered = Array.isArray(asked.row.services) ? (asked.row.services as PlanRow[]) : [];
  if (offered.length) return { ok: true as const, mode: "r" as SpeedMode, speeds: speedsFrom(offered) };
  const reply = await pi.get(PLANS_PATH, { username });
  if (reply === null) return { ok: false as const, reason: "unavailable" };
  const current = Number(asked.row.service_id);
  return { ok: true as const, mode: "c" as SpeedMode, speeds: speedsFrom(unwrapList(reply) as PlanRow[]).filter((p) => p.id !== current) };
}

const REFILLS_PATH = "/api/user/get_refill_service/";
const ADDONS_PATH = "/api/user/get_addon_packages/";
/** The add-ons an account already has, with when each ends. */
const OWNED_PATH = "/api/user/addons/";

type ItemRow = { id?: unknown; quotagb?: unknown; name?: unknown; period?: unknown; price?: unknown };

function itemName(op: ExtraOp, row: ItemRow): string | undefined {
  if (op === "refill") return Number(row.quotagb) > 0 ? `${Number(row.quotagb)} GB` : undefined;
  const name = text(row.name, 50);
  const months = Number(row.period);
  return name && months > 0 ? `${name} (${months} ${months === 1 ? "month" : "months"})` : name;
}

/** The quotas or add-ons PI offers this account. */
async function items(pi: PiClient, op: ExtraOp, username: string) {
  const reply = await pi.get(op === "refill" ? REFILLS_PATH : ADDONS_PATH, { username });
  if (reply === null) return { ok: false as const, reason: "unavailable" };
  const speeds: Speed[] = [];
  for (const row of unwrapList(reply) as ItemRow[]) {
    const name = itemName(op, row);
    if (isServiceId(row.id) && name) speeds.push({ id: Number(row.id), name, price: text(String(row.price ?? ""), 20) });
  }
  return { ok: true as const, mode: (op === "refill" ? "f" : "a") as SpeedMode, speeds: speeds.slice(0, 60) };
}

async function ownedAddon(pi: PiClient, username: string, id: number) {
  const reply = await pi.get(OWNED_PATH, { username });
  if (reply === null) return null;
  const has = unwrapList(reply).find((row) => Number(row.package_id) === id);
  return { ends: has ? String(has.expiry_date ?? "") : undefined, autoRenew: !!has?.auto_renew };
}

/** Asks PI what a charged change would cost, and builds the one request that would make it. */
async function offer(pi: PiClient, op: PricedOp, username: string, choice?: number) {
  if (op === "adddays") {
    if (!isDays(choice)) return { ok: false as const, reason: "bad_days" };
    const reply = (await pi.request("POST", BULK_PATH, { body: daysBody("checkadddays", username, choice) })) as Reply;
    const row = rowFor(reply, username);
    if (!reply || reply.success === false) return refused(reply?.message);
    if (row?.success === false) return refused(row.msg);
    const total = (reply.body as { total?: unknown } | undefined)?.total;
    // No row for this account, or no total, is no price.
    if (!row || total === undefined || total === null || !Number.isFinite(Number(total))) return { ok: false as const, reason: "no_price" };
    return { ok: true as const, body: daysBody("adddays", username, choice), total: Number(total), plan: undefined };
  }
  if (isExtra(op)) {
    // Nothing has a price until one is picked.
    if (choice === undefined) return { ok: false as const, reason: "choose_service" };
    const open = await items(pi, op, username);
    if (!open.ok) return open;
    const chosen = open.speeds.find((p) => p.id === choice);
    if (!chosen) return { ok: false as const, reason: "bad_service" };
    const total = Number(chosen.price);
    if (chosen.price === undefined || !Number.isFinite(total)) return { ok: false as const, reason: "no_price" };
    if (op === "refill") return { ok: true as const, body: refillBody(username, choice), total, plan: chosen.name };
    // Whether it renews by itself stays as it is: off for an add-on not yet had.
    const owned = await ownedAddon(pi, username, choice);
    if (!owned) return { ok: false as const, reason: "unavailable" };
    return { ok: true as const, body: addonBody(username, choice, owned.autoRenew), total, plan: chosen.name, had: owned.ends };
  }
  const service = choice;
  if (op === "changeservice") {
    if (service === undefined) return { ok: false as const, reason: "bad_service" };
    const open = await choices(pi, username);
    if (!open.ok) return open;
    const chosen = open.mode === "c" ? open.speeds.find((p) => p.id === service) : undefined;
    if (!chosen) return { ok: false as const, reason: "bad_service" };
    const reply = (await pi.request("POST", BULK_PATH, { body: changeCheckBody(username, String(service)) })) as Reply;
    const cost = reply?.body as { price?: unknown; freetime_price?: unknown } | undefined;
    if (!reply || reply.success === false) return refused(reply?.message);
    // Negative is money back to the reseller.
    const total = money(cost?.price) + money(cost?.freetime_price);
    if (cost?.price === undefined || cost.price === null || !Number.isFinite(total)) return { ok: false as const, reason: "no_price" };
    return { ok: true as const, body: changeBody(username, service), total: Math.round(total * 100) / 100, plan: chosen.name };
  }
  const asked = await check(pi, op === "renew" ? "renewcheck" : "checkresetfup", username);
  if (!asked.row) return asked.no;
  const { row } = asked;
  if (op === "resetfup") {
    // As the panel shows it: no price on the row is no charge.
    const total = money(row.price);
    if (!Number.isFinite(total)) return { ok: false as const, reason: "no_price" };
    return { ok: true as const, body: bulkBody(op, username), total, plan: undefined };
  }
  // An expired account can offer other plans; the choosing is the owner's.
  const services = Array.isArray(row.services) ? (row.services as PlanRow[]) : [];
  const chosen = service === undefined ? undefined : services.find((s) => Number(s?.service_id) === service);
  if (service !== undefined && !chosen) return { ok: false as const, reason: "bad_service" };
  if (!chosen && services.length && !services.some((s) => s?.service_id === row.service_id)) {
    return { ok: false as const, reason: "choose_service" };
  }
  // A chosen plan brings its own price and free time; the address and add-ons stay the account's.
  const plan = chosen
    ? { id: chosen.service_id, price: chosen.price, freetime: chosen.freetime_price, name: chosen.shortname }
    : { id: row.service_id, price: row.price, freetime: row.freetime_price, name: row.servicename };
  const total = money(plan.price) + money(plan.freetime) + money(row.static_price) + money(row.addon_price);
  if (plan.price === undefined || plan.price === null || !Number.isFinite(total) || !isServiceId(plan.id)) {
    return { ok: false as const, reason: "no_price" };
  }
  return { ok: true as const, body: renewBody(username, plan.id), total: Math.round(total * 100) / 100, plan: text(plan.name, 60) };
}

type Named = { who: Who; expires?: string; answer?: undefined } | { answer: PricedAnswer; who?: undefined; expires?: undefined };
async function subscriberNamed(pi: PiClient, value: string): Promise<Named> {
  const matches = await search(pi, "username", value);
  if (matches === null) return { answer: { ok: false, reason: "unavailable" } };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { answer: { ok: true, found: matches.length } };
  return { who: whoIs(row), expires: text(row.expire_datetime, 10) };
}

/** The plans the owner can choose for one subscriber. Changes nothing. */
export async function speeds(pi: PiClient, value: string): Promise<PricedAnswer> {
  const named = await subscriberNamed(pi, value);
  if (named.answer) return named.answer;
  const open = await choices(pi, named.who.username);
  if (!open.ok) return open;
  return { found: 1, ...named.who, ...open };
}

/** The price of a charged change, remembered so the confirm can be held to it. */
export async function quote(pi: PiClient, quotes: Quotes, op: PricedOp, value: string, now = Date.now(), choice?: number): Promise<PricedAnswer> {
  const named = await subscriberNamed(pi, value);
  if (named.answer) return named.answer;
  const { who } = named;
  const { username } = who;
  quotes.delete(`${op}:${username}`);
  const asked = await offer(pi, op, username, choice);
  // No plan to renew on until one is chosen: answer with the choices instead of a price.
  if (!asked.ok && asked.reason === "choose_service") {
    const open = isExtra(op) ? await items(pi, op, username) : await choices(pi, username);
    return open.ok ? { found: 1, ...who, ...open } : open;
  }
  if (!asked.ok) return asked;
  quotes.set(`${op}:${username}`, { print: JSON.stringify([asked.body, asked.total]), at: now, choice });
  const wallet = unwrapObject(await pi.get(MONEY_PATH).catch(() => null));
  const extra = op === "adddays" ? { days: choice, expires: named.expires } : {};
  return { ok: true, found: 1, ...who, ...extra, total: asked.total, plan: asked.plan, currency: text(wallet?.currency, 8), balance: num(wallet?.money) };
}

/** A charge that went through is never held up, or called unsure, for its balance. */
const BALANCE_WAIT_MS = 3_000;

/** What is left of the reseller's balance, read after a charge; nothing when PI is slow or will not say. */
async function balanceLeft(pi: PiClient): Promise<{ currency?: string; balance?: number }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), BALANCE_WAIT_MS)));
  const wallet = unwrapObject(await Promise.race([pi.get(MONEY_PATH).catch(() => null), late]));
  clearTimeout(timer);
  return { currency: text(wallet?.currency, 8), balance: num(wallet?.money) };
}

/**
 * The charged change itself, once per quote: PI is asked again first, and a price
 * or a plan that moved since the owner saw it stops it. Once the request has gone,
 * anything but a clear yes or no is "unsure", never "failed".
 */
export async function charge(pi: PiClient, quotes: Quotes, op: PricedOp, value: string, now = Date.now()): Promise<PricedAnswer> {
  const named = await subscriberNamed(pi, value);
  if (named.answer) return named.answer;
  const { who } = named;
  const { username } = who;
  const key = `${op}:${username}`;
  const seen = quotes.get(key);
  // Spent here, with no await in between, so a second confirm finds nothing.
  quotes.delete(key);
  if (!seen || now - seen.at > QUOTE_MINUTES * 60_000) return { ok: false, reason: "quote_expired" };
  // The plan or the days are the ones quoted: a confirm cannot name others.
  const asked = await offer(pi, op, username, seen.choice);
  if (!asked.ok) return asked;
  if (JSON.stringify([asked.body, asked.total]) !== seen.print) return { ok: false, reason: "price_changed" };
  let reply: Reply;
  try {
    reply = (await pi.request("POST", BULK_PATH, { body: asked.body })) as Reply;
  } catch {
    return { ok: false, reason: "unsure" };
  }
  if (reply?.success === false) return refused(reply.message);
  const row = rowFor(reply, username);
  if (row?.success === false) return refused(row.msg);
  if (op === "adddays") {
    // The end date is the answer: it moved, or the owner is told to look.
    const after = await subscriberNamed(pi, username).catch(() => null);
    if (!after?.expires || after.expires === named.expires) return { ok: false, reason: "unsure" };
    return { ok: true, found: 1, ...who, days: seen.choice, expires: after.expires, total: asked.total, ...(await balanceLeft(pi)) };
  }
  if (op === "addon") {
    // The add-on's own end date is the answer, as the end date is for added days.
    const after = await ownedAddon(pi, username, seen.choice!).catch(() => null);
    if (!after?.ends || after.ends === ("had" in asked ? asked.had : undefined)) return { ok: false, reason: "unsure" };
    return { ok: true, found: 1, ...who, total: asked.total, plan: asked.plan, ...(await balanceLeft(pi)) };
  }
  // A change about one account may answer without a row for it.
  const done = row ? row.success === true : (op === "changeservice" || op === "refill") && reply?.success === true;
  if (!done) return { ok: false, reason: "unsure" };
  return { ok: true, found: 1, ...who, total: asked.total, plan: asked.plan, ...(await balanceLeft(pi)) };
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
export type PlansAnswer = ({ ok: true; found: number; plans?: Plan[] } & Partial<Who>) | { ok: false; reason: string };
export type SessionsAnswer = ({ ok: true; found: number; sessions?: Session[] } & Partial<Who>) | { ok: false; reason: string };

const SESSIONS_PATH = "/api/sessions/list";

/** One GET about one subscriber of the owner's, by exact username. */
async function about<A extends object>(pi: PiClient, value: string, path: string, take: (reply: unknown) => A) {
  const matches = await search(pi, "username", value);
  if (matches === null) return { ok: false as const, reason: "unavailable" };
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true as const, found: matches.length };
  const who = whoIs(row);
  const reply = await pi.get(path, { username: who.username });
  if (reply === null || (reply as { success?: unknown }).success === false) return { ok: false as const, reason: "pi_refused" };
  return { ok: true as const, found: 1, ...who, ...take(reply) };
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
      /** Expired in the last ninety days and not renewed, the most recent first. */
      lapsedTotal: number;
      lapsed: Expiring[];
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
const LAPSED_DAYS = 90;
const DAY_MS = 86_400_000;

/** The day in Lebanon, as the end dates are compared with it. */
const lebanonToday = (now: Date) => Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(now));
const daysUntil = (row: { expire_datetime?: unknown }, today: number) => (Date.parse(String(row.expire_datetime ?? "").slice(0, 10)) - today) / DAY_MS;

/** The groups the summary counts, each of which can be listed. */
export const CATEGORIES = ["online", "offline", "active", "expired", "suspended", "cancelled", "expiring"] as const;
export type Category = (typeof CATEGORIES)[number];
/** A WhatsApp list holds ten rows: seven names, and the way on, back and out. */
export const LIST_PAGE = 7;

export type CategoryAnswer =
  | { ok: true; category: Category; total: number; page: number; pages: number; customers: { username: string; name?: string; days?: number }[]; partial: boolean }
  | { ok: false; reason: string };

/** One page of one group's subscribers. Read only. */
export async function categoryList(pi: PiClient, value: string, wanted = 1, now: Date = new Date()): Promise<CategoryAnswer> {
  const category = CATEGORIES.find((c) => c === value);
  if (!category) return { ok: false, reason: "bad_value" };
  const { path, sizeParam } = PI_CONTRACT.usersList;
  // Online and offline are the panel's own filters; the rest is told apart as the summary does it.
  const status = category === "online" ? 1 : category === "offline" ? 2 : 0;
  const body = await pi.get(path, { ...LIST_QUERY, status, [sizeParam]: 5000 });
  const rows = unwrapList(body);
  // Nobody online is an answer; an empty whole list is not.
  if (body === null || (!rows.length && !status)) return { ok: false, reason: "unavailable" };
  const today = lebanonToday(now);
  const found: { username: string; name?: string; days?: number }[] = [];
  for (const row of rows) {
    const customer = mapCustomer(row);
    if (!customer) continue;
    const standing = row.status === "grey" ? "SUSPENDED" : customer.status;
    const left = daysUntil(row, today);
    const days = Number.isFinite(left) ? left : undefined;
    const belongs =
      category === "online" || category === "offline"
        ? true
        : category === "expiring"
          ? (standing === "ACTIVE" || standing === "EXPIRED") && days !== undefined && days >= 0 && days <= EXPIRING_DAYS
          : standing === { active: "ACTIVE", expired: "EXPIRED", suspended: "SUSPENDED", cancelled: "TERMINATED" }[category];
    if (belongs) found.push({ username: customer.username, name: customer.fullName, days });
  }
  const byName = (a: { username: string }, b: { username: string }) => a.username.localeCompare(b.username);
  // Those about to end: soonest first. Those ended: the latest first.
  if (category === "expiring") found.sort((a, b) => a.days! - b.days! || byName(a, b));
  else if (category === "expired") found.sort((a, b) => (b.days ?? -Infinity) - (a.days ?? -Infinity) || byName(a, b));
  else found.sort(byName);
  const pages = Math.max(1, Math.ceil(found.length / LIST_PAGE));
  const page = Math.min(Math.max(1, wanted), pages);
  const held = Number(unwrapObject(body)?.itemscount);
  return {
    ok: true,
    category,
    total: found.length,
    page,
    pages,
    customers: found.slice((page - 1) * LIST_PAGE, page * LIST_PAGE),
    partial: Number.isFinite(held) && held > rows.length,
  };
}

/** Every subscriber in the owner's own list, counted, and those who expire from today on. */
export async function summary(pi: PiClient, now: Date = new Date()): Promise<Summary> {
  const { path, sizeParam } = PI_CONTRACT.usersList;
  const body = await pi.get(path, { ...LIST_QUERY, [sizeParam]: 5000 });
  const rows = unwrapList(body);
  if (body === null || !rows.length) return { ok: false, reason: "unavailable" };
  const today = lebanonToday(now);
  const counts = { ACTIVE: 0, EXPIRED: 0, SUSPENDED: 0, TERMINATED: 0, UNKNOWN: 0 };
  const expiring: Expiring[] = [];
  const lapsed: Expiring[] = [];
  let total = 0;
  for (const row of rows) {
    const customer = mapCustomer(row);
    if (!customer) continue;
    total += 1;
    // A deactivated account is listed grey.
    const status = row.status === "grey" ? "SUSPENDED" : customer.status;
    counts[status] += 1;
    const days = daysUntil(row, today);
    if ((status === "ACTIVE" || status === "EXPIRED") && days >= 0 && days <= EXPIRING_DAYS) {
      expiring.push({ username: customer.username, name: customer.fullName, days });
    } else if (status === "EXPIRED" && days < 0 && days >= -LAPSED_DAYS) {
      lapsed.push({ username: customer.username, name: customer.fullName, days });
    }
  }
  expiring.sort((a, b) => a.days - b.days || a.username.localeCompare(b.username));
  lapsed.sort((a, b) => b.days - a.days || a.username.localeCompare(b.username));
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
    lapsedTotal: lapsed.length,
    lapsed: lapsed.slice(0, EXPIRING_LIMIT),
    partial: Number.isFinite(held) && held > rows.length,
  };
}

/** Who is to be reminded today: ending in two or three days, in a day or less, or just ended. */
export interface Due {
  username: string;
  name?: string;
  phone?: string;
  expires: string;
  stage: "soon" | "tomorrow" | "ended";
}
export type Account = Omit<Due, "stage">;
export type DueAnswer = { ok: true; due: Due[]; accounts: Account[]; partial: boolean } | { ok: false; reason: string };

/** Read only. Suspended and cancelled accounts are never listed, nor ones long ended. */
export async function due(pi: PiClient, now: Date = new Date()): Promise<DueAnswer> {
  const { path, sizeParam } = PI_CONTRACT.usersList;
  const body = await pi.get(path, { ...LIST_QUERY, [sizeParam]: 5000 });
  const rows = unwrapList(body);
  if (body === null || !rows.length) return { ok: false, reason: "unavailable" };
  const today = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(now));
  const out: Due[] = [];
  const accounts: Account[] = [];
  for (const row of rows) {
    const customer = mapCustomer(row);
    if (!customer || row.status === "grey") continue;
    const expires = String(row.expire_datetime ?? "").slice(0, 10);
    const days = (Date.parse(expires) - today) / DAY_MS;
    if (!Number.isFinite(days) || (customer.status !== "ACTIVE" && customer.status !== "EXPIRED")) continue;
    const who = whoIs(row);
    const account = { username: who.username, name: who.name, phone: text(row.phone, 60), expires };
    accounts.push(account);
    const stage =
      customer.status === "ACTIVE"
        ? days === 2 || days === 3 ? "soon" : days === 0 || days === 1 ? "tomorrow" : null
        : customer.status === "EXPIRED" && (days === 0 || days === -1) ? "ended" : null;
    if (stage) out.push({ ...account, stage });
  }
  const held = Number(unwrapObject(body)?.itemscount);
  return { ok: true, due: out.slice(0, 1000), accounts: accounts.slice(0, 5000), partial: Number.isFinite(held) && held > rows.length };
}

type Handled<A> = { code: number; answer: A | { ok: false; reason: string } };

const tokenMatches = (expected: string, offered: string) => !!expected && timingSafeEqual(digest(expected), digest(offered));

/** POST /summary: no question to ask, so only the token. */
/** POST /due. */
export async function handleDue(pi: PiClient, expectedToken: string, offeredToken: string): Promise<Handled<DueAnswer>> {
  if (!tokenMatches(expectedToken, offeredToken)) return { code: 401, answer: { ok: false, reason: "unauthorised" } };
  try {
    return { code: 200, answer: await due(pi) };
  } catch {
    return { code: 200, answer: { ok: false, reason: "pi_failed" } };
  }
}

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
  run: (kind: "username" | "name", value: string, choice: number | undefined, body: Record<string, unknown>) => Promise<A>,
): Promise<Handled<A>> {
  if (!tokenMatches(expectedToken, offeredToken)) {
    return { code: 401, answer: { ok: false, reason: "unauthorised" } };
  }
  let body: { kind?: unknown; value?: unknown; service?: unknown; days?: unknown };
  try {
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return { code: 400, answer: { ok: false, reason: "bad_json" } };
  }
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if (typeof body.kind !== "string" || !kinds.includes(body.kind) || !value || value.length > 80) {
    return { code: 422, answer: { ok: false, reason: "bad_request" } };
  }
  const { service, days } = body;
  if (days !== undefined && !isDays(days)) return { code: 422, answer: { ok: false, reason: "bad_request" } };
  if (service !== undefined && !(Number.isInteger(service) && (service as number) > 0 && (service as number) < 1e9)) {
    return { code: 422, answer: { ok: false, reason: "bad_request" } };
  }
  try {
    return { code: 200, answer: await run(body.kind as "username" | "name", value, (days ?? service) as number | undefined, body) };
  } catch {
    // The reason can carry an address or a response, so it stays here.
    return { code: 200, answer: { ok: false, reason: "pi_failed" } };
  }
}

/** POST /status, as a plain function so it is testable without a socket. */
export function handleStatus(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<Answer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username", "name"], (kind, value) => lookup(pi, kind, value));
}

/** POST /resetmac, /disconnect. By username only: a name can fit more than the person meant. */
export const handleWrite =
  (op: WriteOp) =>
  (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<WriteAnswer>> =>
    handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => bulkAction(pi, op, value));

/** POST /inactivequote, /activatequote (read only), /inactive, /activate. */
export const handleSwitch =
  (op: SwitchOp, busy?: Set<string>) =>
  (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<WriteAnswer>> =>
    handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) =>
      busy ? switchAccount(pi, busy, op, value) : switchPreview(pi, op, value),
    );

/** POST /renewquote, /renew, /resetfupquote, /resetfup, /changeservicequote, /changeservice, /adddaysquote, /adddays, /refillquote, /refill, /addonquote, /addon. */
export const handlePriced =
  (op: PricedOp, step: typeof quote | typeof charge, quotes: Quotes) =>
  (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PricedAnswer>> =>
    handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value, choice) =>
      // Only a question names a plan or days; the charge takes what was quoted.
      step === quote ? quote(pi, quotes, op, value, Date.now(), choice) : charge(pi, quotes, op, value),
    );

/** POST /newuserplans, /newuserquote (both read only), /newuser. */
export const handleNewUser =
  (step: "plans" | "draft" | "create", drafts: Drafts) =>
  (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PricedAnswer>> =>
    handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value, service, body) =>
      step === "plans"
        ? newUserPlans(pi, value)
        : step === "draft"
          ? newUserDraft(pi, drafts, value, { name: body.name, password: body.password, service, phone: body.phone, address: body.address })
          : createUser(pi, drafts, value),
    );

/** One spelling to compare names by: case, hamza, ta marbuta and the marks aside. */
const fold = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();

/** Subscribers whose name or username has every word of this text: a few, to pick from. Read only. */
export type FindAnswer = { ok: true; found: number; matches?: Who[] } | { ok: false; reason: string };
const FIND_LIMIT = 9;

export async function find(pi: PiClient, value: string): Promise<FindAnswer> {
  const text = value.normalize("NFC").trim();
  if ([...text].length < 2 || [...text].length > 80) return { ok: false, reason: "bad_value" };
  const { path, sizeParam } = PI_CONTRACT.usersList;
  const body = await pi.get(path, { ...LIST_QUERY, [sizeParam]: 5000 });
  if (body === null) return { ok: false, reason: "unavailable" };
  const all = unwrapList(body).filter((row) => mapCustomer(row));
  // A username or a name typed whole means that one, however many others contain it.
  const username = all.filter((row) => mapCustomer(row)!.username.toLowerCase() === text.toLowerCase());
  const exact = username.length ? username : all.filter((row) => fold(mapCustomer(row)!.fullName ?? "") === fold(text));
  const words = fold(text).split(" ");
  const rows = exact.length
    ? exact
    : all.filter((row) => {
        const { username, fullName } = mapCustomer(row)!;
        const held = `${fold(fullName ?? "")} ${fold(username)}`;
        return words.every((word) => held.includes(word));
      });
  return { ok: true, found: rows.length, matches: rows.slice(0, FIND_LIMIT).map(whoIs) };
}

/** POST /list: the group is the "value", and the page rides in the choice's number. */
export function handleList(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<CategoryAnswer>> {
  return handle(expectedToken, offeredToken, rawBody, ["category"], (_kind, value, page) => categoryList(pi, value, page));
}

/** The password PI holds for one subscriber, for the owner to read. Never logged, never stored. */
export type PasswordAnswer = ({ ok: true; found: number; password?: string } & Partial<Who>) | { ok: false; reason: string };

export async function passwordOf(pi: PiClient, username: string): Promise<PasswordAnswer> {
  if (!EDIT_USERNAME.test(username)) return { ok: false, reason: "bad_user" };
  const record = await recordOf(pi, username);
  if (record === null) return { ok: false, reason: "unavailable" };
  if (record === "gone") return { ok: true, found: 0 };
  const password = typeof record.info.password === "string" ? record.info.password.slice(0, 64) : "";
  if (!password) return { ok: false, reason: "no_password" };
  return { ok: true, found: 1, ...whoOfRecord(record), password };
}

/** POST /find (a name), /password (a username). */
export const handleFind = (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<FindAnswer>> =>
  handle(expectedToken, offeredToken, rawBody, ["name"], (_kind, value) => find(pi, value));

export const handlePassword = (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PasswordAnswer>> =>
  handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => passwordOf(pi, value));

/** POST /editquote (read only), /edit. By username only. */
export const handleEdit =
  (step: "quote" | "send", edits: Edits) =>
  (pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<EditAnswer>> =>
    handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value, _choice, body) =>
      step === "quote" ? editQuote(pi, edits, value, { field: body.field, text: body.text }) : editSend(pi, edits, value),
    );

/** POST /speeds. */
export function handleSpeeds(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<Handled<PricedAnswer>> {
  return handle(expectedToken, offeredToken, rawBody, ["username"], (_kind, value) => speeds(pi, value));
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
