import { describe, expect, it } from "vitest";
import { categoryList, find, charge, due, handleDue, handlePing, handlePlans, handleSessions, quote, speeds, switchAccount, switchPreview, createUser, newUserDraft, newUserPlans, type Drafts, handleStatus, handleSummary, handleWrite, readOnlyClient, summary, writeClient, type Quotes } from "../src/bridge.js";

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

  it("sends disconnect with its own operation", async () => {
    writes.length = 0;
    await handleWrite("disconnect")(client(), token, token, JSON.stringify({ kind: "username", value: "cust1" }));
    expect(writes).toEqual(['/api/user/bulk/actions/ {"op":"disconnect","ids":[{"username":"cust1"}]}']);
  });

  it("sends the captured body for that one subscriber, in PI's spelling", async () => {
    writes.length = 0;
    const { answer } = await reset({ kind: "username", value: "CUST1" });
    expect(answer).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One" });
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
      { op: "inactive", ids: [{ username: "cust1" }], force: true },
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
      // Expired two days ago and not renewed.
      lapsedTotal: 1, lapsed: [{ username: "past", name: undefined, days: -2 }],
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

describe("ISP bridge: changes PI charges for", () => {
  const sent: string[] = [];
  let price: Record<string, unknown>;
  let result: unknown;
  const client = () =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        if (path === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (path === "/api/getmoney") return new Response(JSON.stringify({ success: true, body: { money: 100, currency: "USD" } }));
        if (init?.method !== "POST") return new Response(JSON.stringify({ success: true, body: { data: rows, itemscount: 2 } }));
        const body = String(init.body);
        sent.push(body);
        const asking = /"op":"(renewcheck|checkresetfup)"/.test(body);
        return new Response(JSON.stringify(asking ? { success: true, body: { data: [{ username: "cust1", ...price }] } } : result));
      }) as typeof fetch,
    });
  const quotes: Quotes = new Map();
  const changes = () => sent.filter((b) => !/"op":"(renewcheck|checkresetfup)"/.test(b));
  const reset = () => {
    sent.length = 0;
    quotes.clear();
    price = { service_id: 7, price: 15, static_price: 2, servicename: "10M", services: [] };
    result = { success: true, body: [{ username: "cust1", success: true }] };
  };

  it("quotes the whole price without changing anything, and charges nothing unasked", async () => {
    reset();
    expect(await charge(client(), quotes, "renew", "cust1")).toEqual({ ok: false, reason: "quote_expired" });
    expect(await quote(client(), quotes, "renew", "CUST1")).toEqual({
      ok: true, found: 1, username: "cust1", name: "Test One", total: 17, plan: "10M", currency: "USD", balance: 100,
    });
    expect(changes()).toEqual([]);
  });

  it("renews once per quote, with the quoted plan", async () => {
    reset();
    await quote(client(), quotes, "renew", "cust1");
    const [first, second] = await Promise.all([charge(client(), quotes, "renew", "cust1"), charge(client(), quotes, "renew", "cust1")]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    expect(changes()).toEqual(['{"op":"renew","ids":[{"username":"cust1","service":7}]}']);
  });

  it("says what is left of the balance after a renewal, and still calls it done when PI will not say", async () => {
    reset();
    await quote(client(), quotes, "renew", "cust1");
    expect(await charge(client(), quotes, "renew", "cust1")).toEqual({
      ok: true, found: 1, username: "cust1", name: "Test One", total: 17, plan: "10M", currency: "USD", balance: 100,
    });
    await quote(client(), quotes, "renew", "cust1");
    const pi = client();
    const read = pi.get.bind(pi);
    pi.get = async (path, params) => {
      if (path === "/api/getmoney") throw new Error("down");
      return read(path, params);
    };
    const done = await charge(pi, quotes, "renew", "cust1");
    expect(done).toMatchObject({ ok: true, total: 17 });
    expect((done as { balance?: number }).balance).toBeUndefined();
  });

  it("stops when the price moved or the quote is old", async () => {
    reset();
    await quote(client(), quotes, "renew", "cust1");
    price = { ...price, price: 20 };
    expect(await charge(client(), quotes, "renew", "cust1")).toEqual({ ok: false, reason: "price_changed" });
    await quote(client(), quotes, "renew", "cust1");
    expect(await charge(client(), quotes, "renew", "cust1", Date.now() + 11 * 60_000)).toEqual({ ok: false, reason: "quote_expired" });
    expect(changes()).toEqual([]);
  });

  it("does not choose a plan for an account that needs one, or invent a price", async () => {
    reset();
    price = { service_id: 7, price: 15, services: [{ service_id: 9, shortname: "20M", price: "20" }] };
    expect(await quote(client(), quotes, "renew", "cust1")).toEqual({
      ok: true, found: 1, username: "cust1", name: "Test One", mode: "r", speeds: [{ id: 9, name: "20M", price: "20" }],
    });
    // Nothing was priced, so there is nothing a confirm could charge.
    expect(await charge(client(), quotes, "renew", "cust1")).toEqual({ ok: false, reason: "quote_expired" });
    price = { service_id: 7, services: [] };
    expect(await quote(client(), quotes, "renew", "cust1")).toEqual({ ok: false, reason: "no_price" });
    price = { success: false, msg: "Not enough balance" };
    expect(await quote(client(), quotes, "renew", "cust1")).toEqual({ ok: false, reason: "pi_refused", message: "Not enough balance" });
  });

  it("calls it done only on PI's yes for that subscriber, and unsure otherwise", async () => {
    for (const [reply, expected] of [
      [{ success: true, body: [] }, { ok: false, reason: "unsure" }],
      [{ success: true, body: [{ username: "cust1", success: false, msg: "no" }] }, { ok: false, reason: "pi_refused", message: "no" }],
      [{ success: false, message: "denied" }, { ok: false, reason: "pi_refused", message: "denied" }],
    ] as const) {
      reset();
      await quote(client(), quotes, "renew", "cust1");
      result = reply;
      expect(await charge(client(), quotes, "renew", "cust1")).toEqual(expected);
    }
  });

  it("quotes and then resets FUP with the panel's two requests", async () => {
    reset();
    price = { price: 3, success: true };
    result = { success: true, body: { data: [{ username: "cust1", success: true, price: 3 }] } };
    expect(await quote(client(), quotes, "resetfup", "cust1")).toMatchObject({ total: 3 });
    expect(await charge(client(), quotes, "resetfup", "cust1")).toMatchObject({ ok: true, total: 3 });
    expect(changes()).toEqual(['{"op":"resetfup","ids":[{"username":"cust1"}]}']);
  });

  it("renews an expired account on the plan that was chosen, at that plan's price", async () => {
    reset();
    price = { service_id: 7, price: 15, static_price: 2, services: [{ service_id: 9, shortname: "20M", price: "20", freetime_price: 1 }] };
    expect(await quote(client(), quotes, "renew", "cust1", Date.now(), 9)).toMatchObject({ total: 23, plan: "20M" });
    expect(await charge(client(), quotes, "renew", "cust1")).toMatchObject({ ok: true, total: 23, plan: "20M" });
    expect(changes()).toEqual(['{"op":"renew","ids":[{"username":"cust1","service":9}]}']);
    // A plan PI did not offer is not one to price.
    expect(await quote(client(), quotes, "renew", "cust1", Date.now(), 4)).toEqual({ ok: false, reason: "bad_service" });
  });

  it("cannot send a speed change in any shape but the panel's two", async () => {
    reset();
    for (const body of [
      { op: "checkchangeservice", username: "cust1", service: 9 },
      { op: "changeservice", data: { username: "cust1", service: "9" } },
      { op: "changeservice", data: { username: "cust1", service: 9, free: true } },
      { op: "changeservice", ids: [{ username: "cust1", service: 9 }] },
    ]) {
      await expect(client().request("POST", "/api/user/bulk/actions/", { body })).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });

  it("cannot send a renewal with an extra field or an odd service", async () => {
    reset();
    for (const ids of [[{ username: "cust1" }], [{ username: "cust1", service: "all" }], [{ username: "cust1", service: 7, months: 12 }]]) {
      await expect(client().request("POST", "/api/user/bulk/actions/", { body: { op: "renew", ids } })).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });
});

describe("ISP bridge: changing a running account's speed", () => {
  const sent: string[] = [];
  let cost: Record<string, unknown>;
  let result: unknown;
  const client = () =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        if (path === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (path === "/api/getmoney") return new Response(JSON.stringify({ success: true, body: { money: 100, currency: "USD" } }));
        if (path === "/api/user/services/") {
          const body = [{ id: 1, service_id: 7, shortname: "10M", price: "15" }, { id: 2, service_id: 9, shortname: "20M", price: "20" }];
          return new Response(JSON.stringify({ success: true, body }));
        }
        if (init?.method !== "POST") return new Response(JSON.stringify({ success: true, body: { data: rows, itemscount: 2 } }));
        const body = String(init.body);
        sent.push(body);
        if (body.includes('"renewcheck"')) return new Response(JSON.stringify({ success: true, body: { data: [{ username: "cust1", service_id: 7, price: 15 }] } }));
        return new Response(JSON.stringify(body.includes('"checkchangeservice"') ? { success: true, body: cost } : result));
      }) as typeof fetch,
    });
  const quotes: Quotes = new Map();
  const changes = () => sent.filter((b) => b.includes('"op":"changeservice"'));
  const reset = () => {
    sent.length = 0;
    quotes.clear();
    cost = { price: -2.5, freetime_price: 0 };
    result = { success: true };
  };

  it("offers every plan but the current one, and changes nothing by asking", async () => {
    reset();
    expect(await speeds(client(), "cust1")).toEqual({
      ok: true, found: 1, username: "cust1", name: "Test One", mode: "c", speeds: [{ id: 9, name: "20M", price: "20" }],
    });
    expect(changes()).toEqual([]);
  });

  it("quotes the difference, a refund included, then sends the change once", async () => {
    reset();
    expect(await quote(client(), quotes, "changeservice", "cust1", Date.now(), 9)).toMatchObject({ total: -2.5, plan: "20M" });
    expect(sent).toContain('{"op":"checkchangeservice","username":"cust1","service":"9"}');
    expect(changes()).toEqual([]);
    expect(await charge(client(), quotes, "changeservice", "cust1")).toMatchObject({ ok: true, plan: "20M" });
    expect(await charge(client(), quotes, "changeservice", "cust1")).toEqual({ ok: false, reason: "quote_expired" });
    expect(changes()).toEqual(['{"op":"changeservice","data":{"username":"cust1","service":9}}']);
  });

  it("refuses the current plan, a missing price, and calls a vague reply unsure", async () => {
    reset();
    expect(await quote(client(), quotes, "changeservice", "cust1", Date.now(), 7)).toEqual({ ok: false, reason: "bad_service" });
    cost = {};
    expect(await quote(client(), quotes, "changeservice", "cust1", Date.now(), 9)).toEqual({ ok: false, reason: "no_price" });
    cost = { price: 4 };
    await quote(client(), quotes, "changeservice", "cust1", Date.now(), 9);
    result = {};
    expect(await charge(client(), quotes, "changeservice", "cust1")).toEqual({ ok: false, reason: "unsure" });
  });
});

describe("ISP bridge: suspend and activate", () => {
  const sent: string[] = [];
  let suspended: boolean;
  let moves: boolean;
  const client = () =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const at = new URL(String(url));
        if (at.pathname === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (init?.method === "POST") {
          sent.push(String(init.body));
          if (moves) suspended = !suspended;
          return new Response(JSON.stringify({ success: true }));
        }
        const data = at.searchParams.get("status") === "4" ? (suspended ? [rows[0]] : []) : rows;
        return new Response(JSON.stringify({ success: true, body: { data, itemscount: data.length } }));
      }) as typeof fetch,
    });
  const reset = (off = false) => {
    sent.length = 0;
    suspended = off;
    moves = true;
  };

  it("suspends, then activates, with PI's one toggle, checking the state first", async () => {
    reset();
    const who = { ok: true, found: 1, username: "cust1", name: "Test One" };
    expect(await switchPreview(client(), "inactive", "cust1")).toEqual(who);
    expect(sent).toEqual([]);
    expect(await switchAccount(client(), new Set(), "inactive", "CUST1")).toEqual(who);
    expect(await switchAccount(client(), new Set(), "activate", "cust1")).toEqual(who);
    expect(sent).toEqual(Array(2).fill('{"op":"inactive","ids":[{"username":"cust1"}]}'));
  });

  it("sends nothing when the account is already there, so a toggle never goes the wrong way", async () => {
    reset(true);
    expect(await switchAccount(client(), new Set(), "inactive", "cust1")).toEqual({ ok: false, reason: "already" });
    reset(false);
    expect(await switchAccount(client(), new Set(), "activate", "cust1")).toEqual({ ok: false, reason: "already" });
    expect(sent).toEqual([]);
  });

  it("toggles once when confirmed twice, and is unsure when the state does not move", async () => {
    reset();
    const busy = new Set<string>();
    const both = await Promise.all([switchAccount(client(), busy, "inactive", "cust1"), switchAccount(client(), busy, "inactive", "cust1")]);
    expect(both.map((a) => a.ok).sort()).toEqual([false, true]);
    expect(sent).toHaveLength(1);
    reset();
    moves = false;
    expect(await switchAccount(client(), busy, "inactive", "cust1")).toEqual({ ok: false, reason: "unsure" });
  });
});

describe("ISP bridge: adding days", () => {
  const sent: string[] = [];
  let expires: string;
  let total: unknown;
  let moves: boolean;
  const client = () =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        if (path === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (path === "/api/getmoney") return new Response(JSON.stringify({ success: true, body: { money: 100, currency: "USD" } }));
        if (init?.method !== "POST") {
          const data = [{ ...rows[0], expire_datetime: expires }];
          return new Response(JSON.stringify({ success: true, body: { data, itemscount: 1 } }));
        }
        const body = String(init.body);
        sent.push(body);
        if (body.includes('"checkadddays"')) return new Response(JSON.stringify({ success: true, body: { data: [{ username: "cust1" }], total } }));
        if (moves) expires = "2027-01-09 10:00";
        return new Response(JSON.stringify({ success: true }));
      }) as typeof fetch,
    });
  const quotes: Quotes = new Map();
  const changes = () => sent.filter((b) => b.includes('"op":"adddays"'));
  const reset = () => {
    sent.length = 0;
    quotes.clear();
    expires = "2027-01-02 10:00";
    total = 3.5;
    moves = true;
  };

  it("prices the days without adding them, then adds the quoted number once", async () => {
    reset();
    expect(await quote(client(), quotes, "adddays", "cust1", Date.now(), 7)).toMatchObject({ days: 7, total: 3.5, expires: "2027-01-02" });
    expect(changes()).toEqual([]);
    expect(await charge(client(), quotes, "adddays", "cust1")).toMatchObject({ ok: true, days: 7, expires: "2027-01-09" });
    expect(changes()).toEqual(['{"op":"adddays","ids":[{"username":"cust1","days":7}]}']);
  });

  it("is unsure when the end date does not move, and sends nothing without a price", async () => {
    reset();
    moves = false;
    await quote(client(), quotes, "adddays", "cust1", Date.now(), 7);
    expect(await charge(client(), quotes, "adddays", "cust1")).toEqual({ ok: false, reason: "unsure" });
    reset();
    total = undefined;
    expect(await quote(client(), quotes, "adddays", "cust1", Date.now(), 7)).toEqual({ ok: false, reason: "no_price" });
    expect(await quote(client(), quotes, "adddays", "cust1")).toEqual({ ok: false, reason: "bad_days" });
    for (const days of [0, 366, "7"]) {
      await expect(client().request("POST", "/api/user/bulk/actions/", { body: { op: "adddays", ids: [{ username: "cust1", days }] } })).rejects.toThrow();
    }
    expect(changes()).toEqual([]);
  });
});

describe("ISP bridge: who is due a reminder", () => {
  const on = (days: number) => new Date(Date.parse("2026-12-08") + days * 86_400_000).toISOString().slice(0, 10) + " 12:00";
  const listed = [
    { username: "in3", shortname: "A", status: "green", phone: "70 123456", expire_datetime: on(3) },
    { username: "in2", status: "red", expire_datetime: on(2) },
    { username: "in1", status: "green", expire_datetime: on(1) },
    { username: "gone0", status: "yellow", expire_datetime: on(0) },
    { username: "gone1", status: "yellow", expire_datetime: on(-1) },
    { username: "longgone", status: "yellow", expire_datetime: on(-9) },
    { username: "later", status: "green", expire_datetime: on(7) },
    { username: "off", status: "grey", expire_datetime: on(1) },
  ].map((row) => ({ ...row, expired: row.status === "yellow" ? 1 : 0, system_blocked: row.status === "grey" ? 1 : 0, line_cancelled: 0 }));
  const client = () =>
    readOnlyClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL) =>
        new Response(JSON.stringify(new URL(String(url)).pathname === "/api/token/" ? { access: "t" } : { success: true, body: { data: listed, itemscount: listed.length } }))) as typeof fetch,
    });

  it("lists those ending soon or just ended, and nobody suspended or long gone", async () => {
    const answer = await due(client(), new Date("2026-12-08T09:00:00Z"));
    expect(answer).toMatchObject({ ok: true, partial: false });
    if (!answer.ok) return;
    expect(answer.due.map((d) => [d.username, d.stage])).toEqual([
      ["in3", "soon"],
      ["in2", "soon"],
      ["in1", "tomorrow"],
      ["gone0", "ended"],
      ["gone1", "ended"],
    ]);
    expect(answer.due[0]).toMatchObject({ name: "A", phone: "70 123456", expires: "2026-12-11" });
    // Every running or ended account's date, for noticing renewals; never a suspended one.
    expect(answer.accounts.map((a) => a.username)).toEqual(["in3", "in2", "in1", "gone0", "gone1", "longgone", "later"]);
  });

  it("answers nobody without the token", async () => {
    expect((await handleDue(client(), "right", "wrong")).code).toBe(401);
  });
});

describe("ISP bridge: refill and add-on", () => {
  const sent: string[] = [];
  let price: unknown;
  let owned: { package_id: number; expiry_date: string; auto_renew: boolean }[];
  let moves: boolean;
  let ownedStatus: number;
  const client = () =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const at = new URL(String(url));
        const answer = (body: unknown, status = 200) => new Response(JSON.stringify({ success: true, body }), { status });
        if (at.pathname === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (at.pathname === "/api/getmoney") return answer({ money: 100, currency: "USD" });
        if (init?.method === "POST") {
          const body = String(init.body);
          sent.push(body);
          if (moves && body.includes('"op":"addon"')) owned = [{ package_id: 4, expiry_date: "2027-02-01", auto_renew: owned[0]?.auto_renew ?? false }];
          return answer(undefined);
        }
        if (at.pathname.startsWith("/api/user/")) expect(at.searchParams.get("username")).toBe("cust1");
        if (at.pathname === "/api/user/get_refill_service/") return answer([{ id: 3, quotagb: 50, price }, { id: 9, quotagb: 0, price: 1 }]);
        if (at.pathname === "/api/user/get_addon_packages/") return answer([{ id: 4, name: "IPTV", period: 1, price }]);
        if (at.pathname === "/api/user/addons/") return answer(owned, ownedStatus);
        return answer({ data: [rows[0]], itemscount: 1 });
      }) as typeof fetch,
    });
  const quotes: Quotes = new Map();
  const reset = () => {
    sent.length = 0;
    quotes.clear();
    price = 5;
    owned = [];
    moves = true;
    ownedStatus = 200;
  };

  it("lists what can be bought, prices the pick, then buys it once", async () => {
    reset();
    expect(await quote(client(), quotes, "refill", "cust1")).toMatchObject({ ok: true, mode: "f", speeds: [{ id: 3, name: "50 GB", price: "5" }] });
    expect(await quote(client(), quotes, "refill", "cust1", Date.now(), 3)).toMatchObject({ plan: "50 GB", total: 5, balance: 100 });
    expect(sent).toEqual([]);
    expect(await charge(client(), quotes, "refill", "cust1")).toMatchObject({ ok: true, plan: "50 GB", total: 5 });
    expect(await charge(client(), quotes, "refill", "cust1")).toEqual({ ok: false, reason: "quote_expired" });
    expect(sent).toEqual(['{"op":"refill","data":{"username":"cust1","period":3}}']);
  });

  it("keeps an add-on's own renewing, and calls it done only when its end date moves", async () => {
    reset();
    owned = [{ package_id: 4, expiry_date: "2027-01-01", auto_renew: true }];
    expect(await quote(client(), quotes, "addon", "cust1", Date.now(), 4)).toMatchObject({ plan: "IPTV (1 month)", total: 5 });
    expect(await charge(client(), quotes, "addon", "cust1")).toMatchObject({ ok: true });
    expect(sent).toEqual(['{"op":"addon","data":{"username":"cust1","period":4,"auto_renew":true}}']);
    reset();
    moves = false;
    await quote(client(), quotes, "addon", "cust1", Date.now(), 4);
    expect(await charge(client(), quotes, "addon", "cust1")).toEqual({ ok: false, reason: "unsure" });
    expect(sent).toEqual(['{"op":"addon","data":{"username":"cust1","period":4,"auto_renew":false}}']);
  });

  it("buys nothing without a price, after a price moved, or in any other shape", async () => {
    reset();
    expect(await quote(client(), quotes, "refill", "cust1", Date.now(), 8)).toEqual({ ok: false, reason: "bad_service" });
    price = undefined;
    expect(await quote(client(), quotes, "refill", "cust1", Date.now(), 3)).toEqual({ ok: false, reason: "no_price" });
    price = 5;
    await quote(client(), quotes, "refill", "cust1", Date.now(), 3);
    price = 6;
    expect(await charge(client(), quotes, "refill", "cust1")).toEqual({ ok: false, reason: "price_changed" });
    ownedStatus = 404;
    expect(await quote(client(), quotes, "addon", "cust1", Date.now(), 4)).toEqual({ ok: false, reason: "unavailable" });
    for (const body of [
      { op: "refill", data: { username: "cust1", period: "3" } },
      { op: "refill", data: { username: "cust1", period: 3, extra: 1 } },
      { op: "addon", data: { username: "cust1", period: 4 } },
    ]) {
      await expect(client().request("POST", "/api/user/bulk/actions/", { body })).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });
});

describe("ISP bridge: new user", () => {
  const sent: string[] = [];
  let list: object[];
  let price: string;
  let status: number;
  let appears: boolean;
  const client = () =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL, init?: RequestInit) => {
        const at = new URL(String(url));
        if (at.pathname === "/api/token/") return new Response(JSON.stringify({ access: "t" }));
        if (at.pathname === "/api/getmoney") return new Response(JSON.stringify({ success: true, body: { money: 100, currency: "USD" } }));
        if (init?.method === "POST") {
          sent.push(String(init.body));
          if (appears) list = [...rows, { ...rows[0], username: "fresh1" }];
          return new Response(JSON.stringify({ success: true }), { status });
        }
        // The one-account form answers with passwords, so it is never asked.
        expect(at.pathname).not.toBe("/api/user/");
        if (at.pathname === "/api/user/services/") {
          // Read through a running account of the owner's.
          expect(at.searchParams.get("username")).toBe("cust1");
          return new Response(JSON.stringify({ success: true, body: [{ id: 1, service_id: 7, shortname: "10M", price }] }));
        }
        return new Response(JSON.stringify({ success: true, body: { data: list, itemscount: list.length } }));
      }) as typeof fetch,
    });
  const drafts: Drafts = new Map();
  const asked = { name: "علي خضر", password: "s3cret!", service: 7, phone: "03 123456", address: "صيدا" };
  const reset = () => {
    sent.length = 0;
    drafts.clear();
    list = rows;
    price = "15";
    status = 200;
    appears = true;
  };

  it("offers plans only for a free username", async () => {
    reset();
    expect(await newUserPlans(client(), "fresh1")).toEqual({ ok: true, found: 1, username: "fresh1", mode: "n", speeds: [{ id: 7, name: "10M", price: "15" }] });
    expect(await newUserPlans(client(), "cust1")).toEqual({ ok: false, reason: "taken" });
    expect(await newUserPlans(client(), "a b")).toEqual({ ok: false, reason: "bad_user" });
  });

  it("drafts without sending anything or answering with the password, then creates once", async () => {
    reset();
    const draft = await newUserDraft(client(), drafts, "fresh1", asked);
    expect(draft).toMatchObject({ ok: true, username: "fresh1", name: "علي خضر", phone: "03 123456", address: "صيدا", plan: "10M", total: 15 });
    expect(JSON.stringify(draft)).not.toContain("s3cret");
    expect(sent).toEqual([]);
    expect(await createUser(client(), drafts, "fresh1")).toMatchObject({ ok: true, username: "fresh1" });
    expect(await createUser(client(), drafts, "fresh1")).toEqual({ ok: false, reason: "quote_expired" });
    expect(sent).toEqual([
      '{"username":"fresh1","password":"s3cret!","confirm-password":"s3cret!","name":"علي خضر","service":7,"phone":"03 123456","address":"صيدا","due-date":"1","email":"","landline":"","line_type":"","line_id":""}',
    ]);
  });

  it("stops on a moved price, and tells a refusal from an unknown", async () => {
    reset();
    await newUserDraft(client(), drafts, "fresh1", asked);
    price = "20";
    expect(await createUser(client(), drafts, "fresh1")).toEqual({ ok: false, reason: "price_changed" });
    expect(sent).toEqual([]);
    reset();
    await newUserDraft(client(), drafts, "fresh1", asked);
    status = 400;
    appears = false;
    expect(await createUser(client(), drafts, "fresh1")).toEqual({ ok: false, reason: "pi_refused" });
    reset();
    await newUserDraft(client(), drafts, "fresh1", asked);
    appears = false;
    expect(await createUser(client(), drafts, "fresh1")).toEqual({ ok: false, reason: "unsure" });
  });

  it("leaves phone and address empty when skipped, and refuses a phone that is not one", async () => {
    reset();
    expect(await newUserDraft(client(), drafts, "fresh1", { ...asked, phone: "call me" })).toEqual({ ok: false, reason: "bad_user" });
    const { name, password, service } = asked;
    await newUserDraft(client(), drafts, "fresh1", { name, password, service });
    await createUser(client(), drafts, "fresh1");
    expect(sent[0]).toContain('"phone":"","address":""');
  });

  it("cannot post a user with any other field", async () => {
    reset();
    const body = { username: "fresh1", password: "s3cret!", "confirm-password": "s3cret!", name: "Ali", service: 7 };
    for (const extra of [{}, { ...body, reseller: "x" }]) {
      await expect(client().request("POST", "/api/user/", { body: extra })).rejects.toThrow();
    }
    expect(sent).toEqual([]);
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
    expect((await handlePlans(client(), token, token, body)).answer).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One", plans: [{ name: "10M", price: "15" }] });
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
    expect(answer).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One", lines: ["result: 1 packet", "result: 3 ms", "loss: 0"] });
    expect(asked.at(-1)).toBe("GET /api/user/ping/ cust1");
  });

  it("falls back to the message, and does not call a refusal a success", async () => {
    expect((await run({ success: true, message: "Alive", body: {} })).answer).toMatchObject({ lines: ["Alive"] });
    expect((await run({ success: false, message: "no" })).answer).toEqual({ ok: false, reason: "pi_refused" });
  });
});

describe("ISP bridge: one group of the summary", () => {
  const now = new Date("2026-12-10T09:00:00Z");
  // As PI lists them: `status` is a colour, the state is in 0/1 flags.
  const row = (username: string, expire: string, status = "green") => ({ username, shortname: username, expire_datetime: expire, status, expired: 0, system_blocked: 0, line_cancelled: 0 });
  const rows = [
    ...Array.from({ length: 9 }, (_, i) => row(`run${i}`, "2027-01-15 00:00:00")),
    row("soon", "2026-12-12 00:00:00"),
    { ...row("old", "2026-11-01 00:00:00", "yellow"), expired: 1 },
    { ...row("late", "2026-12-08 00:00:00", "yellow"), expired: 1 },
    row("held", "2027-01-15 00:00:00", "grey"),
  ];
  const asked: string[] = [];
  const client = (data: unknown[] = rows) =>
    readOnlyClient({
      baseUrl: "https://pi.example.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: unknown) => {
        const at = new URL(String(url));
        if (at.pathname === "/api/token/") return new Response(JSON.stringify({ access: "a", refresh: "r" }));
        asked.push(at.searchParams.get("status") ?? "");
        return new Response(JSON.stringify({ body: { data, itemscount: data.length } }));
      }) as typeof fetch,
    });

  it("lists seven at a time, and keeps a page that is out of range inside the list", async () => {
    const first = await categoryList(client(), "active", 1, now);
    expect(first).toMatchObject({ ok: true, total: 10, page: 1, pages: 2 });
    const last = await categoryList(client(), "active", 99, now);
    expect(last).toMatchObject({ ok: true, page: 2 });
    expect(last.ok && last.customers).toHaveLength(3);
  });

  it("tells the groups apart, the latest ended first", async () => {
    const names = async (group: string) => {
      const answer = await categoryList(client(), group, 1, now);
      return answer.ok ? answer.customers.map((c) => c.username) : answer.reason;
    };
    expect(await names("expired")).toEqual(["late", "old"]);
    expect(await names("suspended")).toEqual(["held"]);
    expect(await names("expiring")).toEqual(["soon"]);
    expect(await names("cancelled")).toEqual([]);
    expect(await names("everyone")).toBe("bad_value");
  });

  it("asks PI's own filter for online and offline, where nobody is an answer", async () => {
    asked.length = 0;
    expect(await categoryList(client([]), "online", 1, now)).toMatchObject({ ok: true, total: 0 });
    expect(await categoryList(client([]), "offline", 1, now)).toMatchObject({ ok: true, total: 0 });
    expect(asked).toEqual(["1", "2"]);
    expect(await categoryList(client([]), "active", 1, now)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("ISP bridge: find by name or part of a username", () => {
  const row = (username: string, shortname: string) => ({ username, shortname, status: "green", expired: 0, system_blocked: 0, line_cancelled: 0 });
  const rows = [row("ankoun22", "Ali Home"), row("ankoun228", "Mohammad Home"), row("cust3", "أحمد علي"), row("cust4", "Mohammad Home 2")];
  const client = () =>
    readOnlyClient({
      baseUrl: "https://pi.example.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: unknown) =>
        new Response(
          JSON.stringify(new URL(String(url)).pathname === "/api/token/" ? { access: "a", refresh: "r" } : { body: { data: rows } }),
        )) as typeof fetch,
    });
  const names = async (query: string) => {
    const answer = await find(client(), query);
    return answer.ok ? (answer.matches ?? []).map((m) => m.username) : answer.reason;
  };

  it("takes a username typed whole as that one account", async () => {
    expect(await names("ANKOUN22")).toEqual(["ankoun22"]);
  });

  it("takes a full name as that one, though longer names contain it", async () => {
    expect(await names("mohammad home")).toEqual(["ankoun228"]);
    expect(await names("mohammad")).toEqual(["ankoun228", "cust4"]);
  });

  it("matches part of a username, every word of a name, and either hamza", async () => {
    expect(await names("228")).toEqual(["ankoun228"]);
    expect(await names("home mohammad")).toEqual(["ankoun228", "cust4"]);
    expect(await names("احمد")).toEqual(["cust3"]);
    expect(await names("nobody")).toEqual([]);
    expect(await names("a")).toBe("bad_value");
  });
});
