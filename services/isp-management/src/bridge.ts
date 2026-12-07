/**
 * The read-only answer behind the owner's WhatsApp "customer status".
 *
 * One question, one GET: PI's own subscriber list, searched. The client given to
 * it is built so that nothing but the login can be anything other than a GET.
 * Nothing here logs the question or the answer.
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

export async function lookup(pi: PiClient, kind: "username" | "name", value: string): Promise<Answer> {
  const { path, searchParam, sizeParam } = PI_CONTRACT.usersList;
  // The panel searches by username only, so a name is matched here over the whole list.
  const body = await pi.get(path, { ...LIST_QUERY, ...(kind === "username" ? { [searchParam]: value, [sizeParam]: 100 } : { [sizeParam]: 5000 }) });
  if (body === null) return { ok: false, reason: "unavailable" };
  const wanted = value.toLowerCase();
  const matches = unwrapList(body).filter((row) => {
    const customer = mapCustomer(row);
    if (!customer) return false;
    return kind === "username" ? customer.username.toLowerCase() === wanted : (customer.fullName ?? "").toLowerCase().includes(wanted);
  });
  const [row] = matches;
  if (matches.length !== 1 || !row) return { ok: true, found: matches.length };
  const customer = mapCustomer(row)!;
  const service = mapService(row, customer.username);
  const { path: overviewPath, idParam } = PI_CONTRACT.userOverview;
  // "Online now" is a nicety: the answer stands without it.
  const overview = unwrapObject(await pi.get(overviewPath, { [idParam]: customer.username }).catch(() => null));
  return {
    ok: true,
    found: 1,
    subscriber: {
      username: customer.username,
      name: customer.fullName,
      status: service.status,
      package: service.package,
      expires: service.expirationDate?.slice(0, 10),
      online: typeof overview?.online === "boolean" ? overview.online : undefined,
      daysLeft: typeof overview?.expires_in_days === "number" ? overview.expires_in_days : undefined,
    },
  };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** POST /status, as a plain function so it is testable without a socket. */
export async function handleStatus(pi: PiClient, expectedToken: string, offeredToken: string, rawBody: string): Promise<{ code: number; answer: Answer }> {
  if (!expectedToken || !timingSafeEqual(digest(expectedToken), digest(offeredToken))) {
    return { code: 401, answer: { ok: false, reason: "unauthorised" } };
  }
  let body: { kind?: unknown; value?: unknown };
  try {
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return { code: 400, answer: { ok: false, reason: "bad_json" } };
  }
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if ((body.kind !== "username" && body.kind !== "name") || !value || value.length > 80) {
    return { code: 422, answer: { ok: false, reason: "bad_request" } };
  }
  try {
    return { code: 200, answer: await lookup(pi, body.kind, value) };
  } catch {
    // The reason can carry an address or a response, so it stays here.
    return { code: 200, answer: { ok: false, reason: "pi_failed" } };
  }
}
