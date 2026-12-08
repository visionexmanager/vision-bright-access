import { describe, expect, it } from "vitest";
import { handlePing, handlePlans, handleRenewCheck, handleSessions, handleStatus, handleSummary, handleWrite, readOnlyClient, summary, writeClient } from "../src/bridge.js";

const rows = [
  // The field names PI really returns.
  { username: "cust1", shortname: "Test One", status: "green", expired: 0, system_blocked: 0, line_cancelled: 0, servicename: "10M", expire_datetime: "2027-01-02 10:00" },
  { username: "cust10", shortname: "Test Two", status: "red", expired: 1, system_blocked: 0, line_cancelled: 0 },
];
const seen: string[] = [];
const pi = () =>
  readOnlyClient({
    baseUrl: "https://pi.test",
    username: "u",
    password: "p",
    fetchImpl: (async (url: URL, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
      const body = String(url).includes("/api/token/")
        ? { access: "t" }
        : String(url).includes("/overview/")
          ? { success: true, body: { online: true, expires_in_days: 26, current_ip: "10.0.0.9", last_seen: "2027-01-01 08:30:00", quota_used_gb: 12.5, quota_total_gb: 100, balance: 0 } }
          : { success: true, body: { data: rows, itemscount: 2 } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });
const token = "k".repeat(64);
const ask = (body: unknown, offered = token) => handleStatus(pi(), token, offered, JSON.stringify(body));

describe("ISP bridge", () => {
  it("answers one exact username, and only that one", async () => {
    const { answer } = await ask({ kind: "username", value: "CUST1" });
    expect(answer).toMatchObject({ ok: true, found: 1, subscriber: { username: "cust1", name: "Test One", status: "ACTIVE", package: "10M", expires: "2027-01-02", online: true, daysLeft: 26, ip: "10.0.0.9", usedGb: 12.5, totalGb: 100, balance: 0 } });
  });

  it("counts, but does not describe, several or no matches", async () => {
    expect((await ask({ kind: "name", value: "test" })).answer).toEqual({ ok: true, found: 2 });
    expect((await ask({ kind: "username", value: "nobody" })).answer).toEqual({ ok: true, found: 0 });
  });

  it("refuses a wrong token before touching PI", async () => {
    seen.length = 0;
    expect((await ask({ kind: "username", value: "cust1" }, "wrong")).code).toBe(401);
    expect(seen).toEqual([]);
  });

  it("cannot write: only the login is a POST", async () => {
    const client = pi();
    seen.length = 0;
    await expect(client.request("POST", "/api/user/bulk/actions/", { body: {} })).rejects.toThrow();
    expect(seen).toEqual(["POST /api/token/"]);
  });
});

describe("ISP bridge: reset MAC", () => {
  const writes: string[] = [];
  const client = (reply: unknown = { success: true }, code = 200) =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        if (path === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (init?.method === "POST") {
          writes.push(`${path} ${String(init.body)}`);
          return new Response(JSON.stringify(reply), { status: code });
        }
        return new Response(JSON.stringify({ success: true, body: { data: rows, itemscount: 2 } }));
      }) as typeof fetch,
    });
  const reset = (body: unknown, pi = client(), offered = token) => handleWrite("resetmac")(pi, token, offered, JSON.stringify(body));

  it("asks PI about a renewal with the check operation, never the renewal", async () => {
    writes.length = 0;
    const ask = (reply: unknown) => handleRenewCheck(client(reply), token, token, JSON.stringify({ kind: "username", value: "CUST1" }));
    const { answer } = await ask({ success: true, body: { price: 15, password: "x" } });
    expect(answer).toEqual({ ok: true, found: 1, username: "cust1", lines: ["price: 15"] });
    expect(writes).toEqual(['/api/user/bulk/actions/ {"op":"renewcheck","ids":[{"username":"cust1"}]}']);
    expect((await ask({ success: false, message: "Not enough balance" })).answer).toMatchObject({ lines: ["Not enough balance"] });
    await expect(client().request("POST", "/api/user/bulk/actions/", { body: { op: "renew", ids: [{ username: "cust1" }] } })).rejects.toThrow();
  });

  it("sends disconnect and reset FUP the same way, each with its own operation", async () => {
    writes.length = 0;
    for (const op of ["disconnect", "resetfup"] as const) {
      await handleWrite(op)(client(), token, token, JSON.stringify({ kind: "username", value: "cust1" }));
    }
    expect(writes).toEqual([
      '/api/user/bulk/actions/ {"op":"disconnect","ids":[{"username":"cust1"}]}',
      '/api/user/bulk/actions/ {"op":"resetfup","ids":[{"username":"cust1"}]}',
    ]);
  });

  it("sends the captured body for that one subscriber, in PI's spelling", async () => {
    writes.length = 0;
    const { answer } = await reset({ kind: "username", value: "CUST1" });
    expect(answer).toEqual({ ok: true, found: 1, username: "cust1" });
    expect(writes).toEqual(['/api/user/bulk/actions/ {"op":"resetmac","ids":[{"username":"cust1"}]}']);
  });

  it("writes nothing for an unknown username, a name or a wrong token", async () => {
    writes.length = 0;
    expect((await reset({ kind: "username", value: "cust" })).answer).toEqual({ ok: true, found: 0 });
    expect((await reset({ kind: "name", value: "Test One" })).code).toBe(422);
    expect((await reset({ kind: "username", value: "cust1" }, client(), "wrong")).code).toBe(401);
    expect(writes).toEqual([]);
  });

  it("does not report success when PI refuses or the route is missing", async () => {
    expect((await reset({ kind: "username", value: "cust1" }, client({ success: false }))).answer).toEqual({ ok: false, reason: "pi_refused" });
    expect((await reset({ kind: "username", value: "cust1" }, client({}, 404))).answer).toEqual({ ok: false, reason: "pi_refused" });
    expect((await reset({ kind: "username", value: "cust1" }, client({}, 500))).answer).toEqual({ ok: false, reason: "pi_failed" });
  });

  it("cannot send any other operation, a second subscriber or an extra field", async () => {
    const pi = client();
    writes.length = 0;
    for (const body of [
      { op: "renew", ids: [{ username: "cust1" }] },
      { op: "inactive", ids: [{ username: "cust1" }] },
      { op: "delete", ids: [{ username: "cust1" }] },
      { op: "resetmac", ids: [{ username: "cust1" }, { username: "cust10" }] },
      { op: "resetmac", ids: [{ username: "cust1" }], all: true },
      {},
    ]) {
      await expect(pi.request("POST", "/api/user/bulk/actions/", { body })).rejects.toThrow();
    }
    await expect(pi.request("PUT", "/api/user/bulk/actions/", { body: {} })).rejects.toThrow();
    expect(writes).toEqual([]);
  });
});

describe("ISP bridge: summary", () => {
  const row = (username: string, expire: string, flags: Record<string, number> = {}) => ({
    username,
    expire_datetime: `${expire} 10:00`,
    expired: 0,
    system_blocked: 0,
    line_cancelled: 0,
    ...flags,
  });
  const list = [
    row("later", "2027-03-09"),
    row("soon", "2027-03-04"),
    row("today", "2027-03-01", { expired: 1 }),
    row("past", "2027-02-27", { expired: 1 }),
    row("blocked", "2027-03-02", { system_blocked: 1 }),
    row("gone", "2027-03-02", { line_cancelled: 1 }),
  ];
  const client = (itemscount = list.length) =>
    readOnlyClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL) =>
        new Response(
          JSON.stringify(
            String(url).includes("/api/token/")
              ? { access: "t" }
              : String(url).includes("/getstats")
                ? { online_count: 4, offline_count: 2 }
                : { success: true, body: { data: list, itemscount } },
          ),
        )) as typeof fetch,
    });
  // 23:30 UTC on 28 February is already 1 March in Lebanon.
  const now = new Date("2027-02-28T23:30:00Z");

  it("counts everyone and lists who expires from today to three days on", async () => {
    expect(await summary(client(), now)).toEqual({
      ok: true, total: 6, online: 4, offline: 2, active: 2, expired: 2, suspended: 1, cancelled: 1, partial: false, expiringTotal: 2,
      expiring: [{ username: "today", name: undefined, days: 0 }, { username: "soon", name: undefined, days: 3 }],
    });
  });

  it("gives the reseller's own balance beside the counts", async () => {
    const withMoney = readOnlyClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL) => {
        const body = String(url).endsWith("/api/token/")
          ? { access: "t" }
          : String(url).endsWith("/api/getmoney")
            ? { success: true, body: { money: 41.5, currency: "USD", time: "now" } }
            : { success: true, body: { data: list, itemscount: list.length } };
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
    expect(await summary(withMoney, now)).toMatchObject({ money: 41.5, currency: "USD" });
  });

  it("says when PI holds more than it returned, and refuses a wrong token", async () => {
    expect(await summary(client(900), now)).toMatchObject({ partial: true });
    expect((await handleSummary(client(), token, "wrong")).code).toBe(401);
  });
});

describe("ISP bridge: plans and sessions", () => {
  const client = () =>
    readOnlyClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL) => {
        const path = new URL(String(url)).pathname;
        const body =
          path === "/api/token/"
            ? { access: "t" }
            : path === "/api/user/services/"
              ? { success: true, body: [{ id: 1, service_id: 2, shortname: "10M", price: "15" }] }
              : path === "/api/sessions/list"
                ? { data: [{ starttime: "2027-01-01 08:00:00", sessiontime: "1h", total: "1 GB" }, { starttime: "2027-01-02 09:00:00", sessiontime: "2h", total: "2 GB" }] }
                : { success: true, body: { data: rows, itemscount: 2 } };
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
  const body = JSON.stringify({ kind: "username", value: "cust1" });

  it("gives the plans with their prices, and the sessions newest first", async () => {
    expect((await handlePlans(client(), token, token, body)).answer).toEqual({ ok: true, found: 1, username: "cust1", plans: [{ name: "10M", price: "15" }] });
    expect((await handleSessions(client(), token, token, body)).answer).toMatchObject({
      sessions: [{ start: "2027-01-02 09:00", duration: "2h", total: "2 GB" }, { start: "2027-01-01 08:00" }],
    });
    expect((await handlePlans(client(), token, "wrong", body)).code).toBe(401);
  });
});

describe("ISP bridge: ping", () => {
  const asked: string[] = [];
  const client = (reply: unknown) =>
    readOnlyClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const u = new URL(String(url));
        if (u.pathname === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        asked.push(`${init?.method ?? "GET"} ${u.pathname} ${u.searchParams.get("username") ?? ""}`);
        return new Response(JSON.stringify(u.pathname === "/api/user/ping/" ? reply : { success: true, body: { data: rows, itemscount: 2 } }));
      }) as typeof fetch,
    });
  const run = (reply: unknown) => handlePing(client(reply), token, token, JSON.stringify({ kind: "username", value: "CUST1" }));

  it("asks the panel's ping with a GET and passes its answer on, line by line", async () => {
    asked.length = 0;
    const { answer } = await run({ success: true, body: { result: "1 packet\n3 ms", password: "x", nested: { loss: 0 } } });
    expect(answer).toEqual({ ok: true, found: 1, username: "cust1", lines: ["result: 1 packet", "result: 3 ms", "loss: 0"] });
    expect(asked.at(-1)).toBe("GET /api/user/ping/ cust1");
  });

  it("falls back to the message, and does not call a refusal a success", async () => {
    expect((await run({ success: true, message: "Alive", body: {} })).answer).toMatchObject({ lines: ["Alive"] });
    expect((await run({ success: false, message: "no" })).answer).toEqual({ ok: false, reason: "pi_refused" });
  });
});
