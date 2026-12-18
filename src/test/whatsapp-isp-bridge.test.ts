import { describe, expect, it, vi } from "vitest";
import { ispExecutor, ispStatusDetail, ispSummaryDetail } from "../../supabase/functions/_shared/whatsappIspBridge.ts";
import { checkIspRequest, ISP_ROUTES } from "../../services/media-processor/src/isp.mjs";

const env: Record<string, string> = {
  MEDIA_PROCESSOR_URL: "https://visionex.app/internal/media",
  MEDIA_PROCESSOR_TOKEN: "processor-token",
  ISP_BRIDGE_TOKEN: "bridge-token",
};
const read = (name: string) => env[name];
const status = { action: "status", kind: "username", value: "cust1" } as const;
const answer = (body: unknown, code = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: code }));

describe("the ISP desk's connected executor", () => {
  it("sends only the question, with both tokens, and words the answer", async () => {
    const fetchImpl = answer({ ok: true, found: 1, subscriber: { username: "cust1", status: "ACTIVE", expires: "2027-01-01" } });
    const result = await ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch })(status);
    expect(result).toEqual({ ok: true, detail: "اسم المستخدم: cust1\nالحالة: Active · شغّال\nبتنتهي: 2027-01-01" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/status");
    expect(init.headers).toMatchObject({ authorization: "Bearer processor-token", "x-isp-token": "bridge-token" });
    expect(JSON.parse(String(init.body))).toEqual({ kind: "username", value: "cust1" });
  });

  it("asks for the whole list without naming anyone, and words both answers", async () => {
    const body = {
      ok: true, total: 5, online: 2, offline: 3, active: 3, expired: 1, suspended: 1, cancelled: 0, expiringTotal: 3, partial: false,
      expiring: [{ username: "cust1", name: "Test One", days: 0 }, { username: "cust2", days: 2 }],
    };
    const fetchImpl = answer(body);
    const run = ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await run({ action: "summary", kind: null, value: "" })).toEqual({
      ok: true,
      detail: "All subscribers: 5\nOnline now: 2\nOffline: 3\nActive: 3\nExpired: 1\nSuspended: 1\nCancelled: 0\nExpiring within 3 days: 3",
      // The same numbers, to open each group from.
      counts: { online: 2, offline: 3, active: 3, expired: 1, suspended: 1, cancelled: 0, expiring: 3 },
    });
    expect(await run({ action: "expiring", kind: null, value: "" })).toEqual({
      ok: true,
      detail: "*Today*\ncust1 - Test One\n*In 2 days*\ncust2\nAnd 1 more.",
      // The same ones, to be offered as taps.
      customers: body.expiring,
    });
    const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/summary");
    expect(init.body).toBe("{}");
    expect(checkIspRequest({}, ISP_ROUTES["/isp/summary"].kinds)).toEqual({ ok: true });
  });

  it("shows what PI answered to a ping", async () => {
    const fetchImpl = answer({ ok: true, found: 1, username: "cust1", lines: ["ping: time: 3 ms"] });
    const run = ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await run({ ...status, action: "ping" })).toEqual({ ok: true, detail: "Username: cust1\ntime: 3 ms" });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/ping");
    expect(checkIspRequest({ kind: "name", value: "Test" }, ISP_ROUTES["/isp/ping"].kinds).ok).toBe(true);
  });

  it("sends Reset MAC to its own route and names who it was sent for", async () => {
    const fetchImpl = answer({ ok: true, found: 1, username: "cust1" });
    const run = ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    const result = await run({ ...status, action: "resetmac" });
    expect(result).toEqual({ ok: true, detail: "Username: cust1\nThe MAC is reset. Have the customer restart the router." });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/resetmac");
  });

  it("sends disconnect to its own route, never by name", async () => {
    const fetchImpl = answer({ ok: true, found: 1, username: "cust1" });
    const run = ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    for (const action of ["disconnect"] as const) {
      expect(await run({ ...status, action })).toMatchObject({ ok: true, detail: expect.stringContaining("cust1") });
      expect((fetchImpl.mock.calls.at(-1) as unknown as [string])[0]).toBe(`https://visionex.app/internal/media/isp/${action}`);
      expect(await run({ action, kind: "name", value: "Test" })).toEqual({ ok: false, reason: "unsupported" });
      expect(checkIspRequest({ kind: "name", value: "Test" }, ISP_ROUTES[`/isp/${action}`].kinds).ok).toBe(false);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not call an unknown username done, and never resets by name", async () => {
    const fetchImpl = answer({ ok: true, found: 0 });
    const run = ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await run({ ...status, action: "resetmac" })).toEqual({ ok: false, reason: "not_found" });
    fetchImpl.mockClear();
    expect(await run({ action: "resetmac", kind: "name", value: "Test" })).toEqual({ ok: false, reason: "unsupported" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(checkIspRequest({ kind: "name", value: "Test" }, ISP_ROUTES["/isp/resetmac"].kinds).ok).toBe(false);
  });

  it("never switches an account found by name", async () => {
    const fetchImpl = answer({ ok: true });
    for (const action of ["inactive", "activate"] as const) {
      const result = await ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch })({ action, kind: "name", value: "Test" });
      expect(result).toEqual({ ok: false, reason: "unsupported" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("looks up before a switch, reports the new state, and never calls a lost switch failed", async () => {
    const who = { ok: true, found: 1, username: "cust1", name: "Test One" };
    const off = { action: "inactive", kind: "username", value: "cust1" } as const;
    const fetchImpl = answer(who);
    const run = ispExecutor("en", { read, fetchImpl });
    expect(await run({ ...off, quote: true })).toEqual({ ok: true, detail: "Username: cust1\nName: Test One" });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/inactivequote");
    expect(await run(off)).toEqual({ ok: true, detail: "Username: cust1\nName: Test One\nThe account is now suspended." });
    expect(await ispExecutor("en", { read, fetchImpl: answer({}, 502) })(off)).toEqual({ ok: false, reason: "unsure" });
    expect(await ispExecutor("en", { read, fetchImpl: answer({ ok: false, reason: "already" }) })(off)).toEqual({ ok: false, reason: "already" });
  });

  it("says not connected without a token, and failed when the bridge refuses", async () => {
    const none = await ispExecutor("ar", { read: (n) => (n === "ISP_BRIDGE_TOKEN" ? undefined : env[n]) })(status);
    expect(none).toEqual({ ok: false, reason: "not_connected" });
    const refused = await ispExecutor("ar", { read, fetchImpl: answer({ ok: false, reason: "unauthorised" }, 401) as unknown as typeof fetch })(status);
    expect(refused).toEqual({ ok: false, reason: "failed" });
  });

  it("words no match and several matches without listing anyone", () => {
    expect(ispStatusDetail({ ok: true, found: 0 }, "en")).toBe("No subscriber matches that.");
    expect(ispStatusDetail({ ok: true, found: 3 }, "ar")).toContain("3");
  });

  it("adds usage, address and balances, and leaves out a quota the plan does not have", () => {
    const subscriber = { username: "cust1", status: "ACTIVE", online: true, ip: "10.0.0.9", usedGb: 12.3456, totalGb: 0, balance: -5 } as const;
    const text = ispStatusDetail({ ok: true, found: 1, subscriber }, "en");
    expect(text).toContain("IP: 10.0.0.9");
    expect(text).toContain("Usage: 12.35 GB");
    expect(text).toContain("Customer balance in PI: -5");
    expect(ispStatusDetail({ ok: true, found: 1, subscriber: { ...subscriber, totalGb: 100 } }, "ar")).toContain("12.35 من 100 GB");
    expect(ispSummaryDetail({ ok: true, total: 1, money: 41.5, currency: "USD" }, "en")).toContain("Your balance: 41.5$");
    expect(ispSummaryDetail({ ok: true, total: 1, money: 41.5, currency: "USD" }, "en", false)).not.toMatch(/balance|41.5/i);
  });

  const offer = { ok: true, found: 1, username: "cust1", name: "Test One", total: 17, plan: "10M", currency: "USD", balance: 100 };
  const renew = { action: "renew", kind: "username", value: "cust1" } as const;
  const priced = "Username: cust1\nName: Test One\nPlan: 10M\nPrice: 17$\nYour balance now: 100$";

  it("asks the price on one route and charges on another", async () => {
    const fetchImpl = answer(offer);
    const run = ispExecutor("en", { read, fetchImpl });
    expect(await run({ ...renew, quote: true })).toEqual({ ok: true, detail: priced });
    expect(String(fetchImpl.mock.calls[0])).toContain("/isp/renewquote");
    await run(renew);
    expect((fetchImpl.mock.calls[1] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/renew");
    expect(await run({ action: "resetfup", kind: "name", value: "x" })).toEqual({ ok: false, reason: "unsupported" });
  });

  it("says what is left of the balance after a renewal", async () => {
    const run = ispExecutor("ar", { read, fetchImpl: answer({ ...offer, balance: 30 }) });
    expect(await run(renew)).toEqual({ ok: true, detail: "اسم المستخدم: cust1\nالاسم: Test One\nالباقة: 10M\nالسعر: 17$\nالرصيد الباقي: 30$" });
    expect(((await run({ ...renew, quote: true })) as { detail: string }).detail).toContain("رصيدك هلق: 30$");
  });

  it("lists speeds on their own route, and prices the chosen one", async () => {
    const choices = { ok: true, found: 1, username: "cust1", mode: "c", speeds: [{ id: 9, name: "20M", price: "20" }] };
    const fetchImpl = answer(choices);
    const run = ispExecutor("en", { read, fetchImpl });
    expect(await run({ ...renew, speeds: true })).toEqual({ ok: true, speeds: { mode: "c", list: choices.speeds } });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/speeds");

    const quoting = answer({ ...offer, total: -2.5 });
    const result = await ispExecutor("en", { read, fetchImpl: quoting })({ ...renew, action: "changeservice", quote: true, service: 9 });
    expect(result).toMatchObject({ ok: true });
    expect((result as { detail: string }).detail).toContain("Back to your balance: 2.5$");
    const [url, init] = quoting.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/changeservicequote");
    expect(JSON.parse(String(init.body))).toEqual({ kind: "username", value: "cust1", service: 9 });
    expect(checkIspRequest({ kind: "username", value: "a", service: 9 })).toEqual({ ok: true, kind: "username", value: "a", service: 9 });
    expect(checkIspRequest({ kind: "username", value: "a", service: "9" }).ok).toBe(false);

    const none = answer({ ...choices, speeds: [] });
    expect(await ispExecutor("en", { read, fetchImpl: none })({ ...renew, speeds: true })).toEqual({ ok: false, reason: "no_speeds" });
  });

  it("prices days on their own route and says when the account then ends", async () => {
    const quoting = answer({ ...offer, plan: undefined, days: 7, expires: "2027-01-02" });
    const result = await ispExecutor("en", { read, fetchImpl: quoting })({ ...renew, action: "adddays", quote: true, days: 7 });
    expect((result as { detail: string }).detail).toContain("Days added: 7\nEnds: 2027-01-02\nPrice: 17$");
    const [url, init] = quoting.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/adddaysquote");
    expect(JSON.parse(String(init.body))).toEqual({ kind: "username", value: "cust1", days: 7 });
    expect(checkIspRequest({ kind: "username", value: "a", days: 7 })).toEqual({ ok: true, kind: "username", value: "a", days: 7 });
    expect(checkIspRequest({ kind: "username", value: "a", days: 400 }).ok).toBe(false);
    expect(await ispExecutor("en", { read, fetchImpl: answer({}, 502) })({ ...renew, action: "adddays" })).toEqual({ ok: false, reason: "unsure" });
  });

  it("drafts a new user on one route and creates on another, never echoing the password", async () => {
    const made = { ok: true, found: 1, username: "fresh1", name: "Test One", plan: "10M", total: 15 };
    const contact = answer({ ...made, phone: "03 123456", address: "Saida" });
    const shown = await ispExecutor("en", { read, fetchImpl: contact })({ action: "newuser", kind: "username", value: "fresh1", quote: true });
    expect((shown as { detail: string }).detail).toContain("Phone: 03 123456\nAddress: Saida\nPlan: 10M");
    expect(checkIspRequest({ kind: "username", value: "a", phone: "1".repeat(21) }, ["username"]).ok).toBe(false);
    const create = { action: "newuser", kind: "username", value: "fresh1" } as const;
    const quoting = answer(made);
    const drafted = await ispExecutor("en", { read, fetchImpl: quoting })({ ...create, quote: true, name: "Test One", service: 7, password: "s3cret!" });
    const [url, init] = quoting.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/newuserquote");
    expect(JSON.parse(String(init.body))).toEqual({ kind: "username", value: "fresh1", name: "Test One", service: 7, password: "s3cret!" });
    expect(JSON.stringify(drafted)).not.toContain("s3cret");
    expect(checkIspRequest(JSON.parse(String(init.body)), ["username"])).toMatchObject({ ok: true, password: "s3cret!", name: "Test One" });

    expect(await ispExecutor("en", { read, fetchImpl: answer(made) })(create)).toEqual({
      ok: true, detail: "Username: fresh1\nName: Test One\nPlan: 10M\nThe account was created.",
    });
    expect(await ispExecutor("en", { read, fetchImpl: answer({}, 502) })(create)).toEqual({ ok: false, reason: "unsure" });
    expect(await ispExecutor("en", { read, fetchImpl: answer({ ok: false, reason: "taken" }) })(create)).toEqual({ ok: false, reason: "taken" });
  });

  it("says first that a renewal check renewed nothing", async () => {
    const fetchImpl = answer(offer);
    const result = await ispExecutor("en", { read, fetchImpl })({ action: "renewcheck", kind: "username", value: "cust1" });
    expect(result).toEqual({ ok: true, detail: `Nothing was renewed; this is only a check.\n${priced}` });
    expect(String(fetchImpl.mock.calls[0])).toContain("/isp/renewquote");
  });

  it("never calls a charge failed once it may have gone through", async () => {
    const lost = vi.fn(async () => {
      throw new Error("timeout");
    }) as unknown as typeof fetch;
    expect(await ispExecutor("en", { read, fetchImpl: lost })(renew)).toEqual({ ok: false, reason: "unsure" });
    expect(await ispExecutor("en", { read, fetchImpl: answer({}, 502) })(renew)).toEqual({ ok: false, reason: "unsure" });
    // Asking the price sends nothing that charges, so that one is only a failure.
    expect(await ispExecutor("en", { read, fetchImpl: lost })({ ...renew, quote: true })).toEqual({ ok: false, reason: "failed" });
    for (const reason of ["unreachable", "bridge_500"]) {
      expect(await ispExecutor("en", { read, fetchImpl: answer({ ok: false, reason }) })(renew)).toEqual({ ok: false, reason: "unsure" });
    }
    expect(await ispExecutor("en", { read, fetchImpl: answer({ ok: false, reason: "pi_failed" }) })(renew)).toEqual({ ok: false, reason: "failed" });
    const stale = answer({ ok: false, reason: "price_changed" });
    expect(await ispExecutor("en", { read, fetchImpl: stale })(renew)).toEqual({ ok: false, reason: "stale" });
  });

  it("words plans and sessions, one per line", async () => {
    const run = (action: "plans" | "sessions", body: object) =>
      ispExecutor("en", { read, fetchImpl: answer({ ok: true, found: 1, username: "cust1", ...body }) })({ action, kind: "username", value: "cust1" });
    expect(await run("plans", { plans: [{ name: "10M", price: "15" }] })).toEqual({ ok: true, detail: "Username: cust1\n10M: 15" });
    expect(await run("sessions", { sessions: [{ start: "2027-01-01 08:00", duration: "2h", total: "1 GB" }] })).toEqual({
      ok: true,
      detail: "Username: cust1\n2027-01-01 08:00, duration 2h, usage 1 GB",
    });
  });

  it("is bounded again at the processor", () => {
    expect(checkIspRequest({ kind: "username", value: " a " })).toEqual({ ok: true, kind: "username", value: "a" });
    expect(checkIspRequest({ kind: "id", value: "a" }).ok).toBe(false);
    expect(checkIspRequest({ kind: "name", value: "x".repeat(81) }).ok).toBe(false);
  });
});

describe("the ISP desk's executor: editing a detail", () => {
  const quoteRequest = { action: "edit", kind: "username", value: "cust1", field: "address", text: "Main St", quote: true } as const;
  const sendRequest = { action: "edit", kind: "username", value: "cust1", field: "address" } as const;

  it("asks the quote and the save on their own routes, and the save carries no value", async () => {
    const fetchImpl = answer({ ok: true, found: 1, username: "cust1", name: "Test One", field: "address", before: "", after: "Main St" });
    const run = ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await run(quoteRequest)).toEqual({ ok: true, detail: "Username: cust1\nName: Test One\nAddress: empty\nBecomes: Main St" });
    expect(await run(sendRequest)).toEqual({ ok: true, detail: "Username: cust1\nName: Test One\nSaved. Address: Main St" });
    const [first, second] = fetchImpl.mock.calls as unknown as [string, RequestInit][][];
    expect((first as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/editquote");
    expect((second as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/edit");
    expect(JSON.parse(String(((first as unknown as [string, RequestInit])[1]).body))).toMatchObject({ kind: "username", value: "cust1", field: "address", text: "Main St" });
    expect(JSON.parse(String(((second as unknown as [string, RequestInit])[1]).body)).text).toBeUndefined();
  });

  it("never words a password, and says only that it changes", async () => {
    const fetchImpl = answer({ ok: true, found: 1, username: "cust1", field: "password" });
    const run = ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch });
    const quoted = await run({ ...quoteRequest, field: "password", text: "NewPass999" });
    const saved = await run({ ...sendRequest, field: "password" });
    expect(quoted).toEqual({ ok: true, detail: "اسم المستخدم: cust1\nكلمة السر رح تتغيّر (ما بتنعرض)." });
    expect(saved).toEqual({ ok: true, detail: "اسم المستخدم: cust1\nتغيّرت كلمة السر." });
  });

  it("words the refusals, and treats a lost answer to a save as unsure", async () => {
    const reasons = async (reason: string, request: typeof sendRequest | typeof quoteRequest) =>
      ispExecutor("en", { read, fetchImpl: answer({ ok: false, reason }) as unknown as typeof fetch })(request);
    expect(await reasons("unchanged", quoteRequest)).toMatchObject({ ok: false, reason: "refused", detail: expect.stringContaining("nothing to change") });
    expect(await reasons("unsupported_shape", quoteRequest)).toMatchObject({ ok: false, reason: "refused", detail: expect.stringContaining("nothing was sent") });
    expect(await reasons("record_changed", sendRequest)).toEqual({ ok: false, reason: "stale" });
    expect(await reasons("quote_expired", sendRequest)).toEqual({ ok: false, reason: "stale" });
    expect(await reasons("unsure", sendRequest)).toEqual({ ok: false, reason: "unsure" });
    const lost = vi.fn(async () => { throw new Error("network"); });
    expect(await ispExecutor("en", { read, fetchImpl: lost as unknown as typeof fetch })(sendRequest)).toEqual({ ok: false, reason: "unsure" });
    expect(await ispExecutor("en", { read, fetchImpl: lost as unknown as typeof fetch })(quoteRequest)).toEqual({ ok: false, reason: "failed" });
  });

  it("is by exact username only, and the processor passes the detail and its value on, bounded", () => {
    expect(ISP_ROUTES["/isp/editquote"]).toEqual({ bridge: "/editquote", kinds: ["username"] });
    expect(ISP_ROUTES["/isp/edit"]).toEqual({ bridge: "/edit", kinds: ["username"] });
    expect(checkIspRequest({ kind: "username", value: "cust1", field: "address", text: "Main St" }, ["username"])).toEqual({ ok: true, kind: "username", value: "cust1", field: "address", text: "Main St" });
    for (const bad of [{ field: "price" }, { field: "discount", text: "1" }, { field: "address", text: "" }, { field: "address", text: "x".repeat(255) }, { field: "address", text: 5 }]) {
      expect(checkIspRequest({ kind: "username", value: "cust1", ...bad }, ["username"]), JSON.stringify(bad)).toEqual({ ok: false, reason: "bad_value" });
    }
    expect(checkIspRequest({ kind: "name", value: "Test One", field: "address", text: "x" }, ["username"])).toEqual({ ok: false, reason: "bad_kind" });
  });
});

describe("the ISP desk's executor: lapsed, find by name, and the password", () => {
  it("asks for who lapsed on its own route and words it, most recent first, with taps", async () => {
    const body = { ok: true, total: 3, lapsed: [{ username: "a", name: "Test One", days: -1 }, { username: "b", days: -1 }, { username: "c", days: -5 }], lapsedTotal: 4, expiring: [], expiringTotal: 0, partial: false };
    const fetchImpl = answer(body);
    const result = await ispExecutor("ar", { read, fetchImpl: fetchImpl as unknown as typeof fetch })({ action: "lapsed", kind: null, value: "" });
    expect(result).toEqual({ ok: true, detail: "*من أمس*\na - Test One\nb\n*من 5 يوم*\nc\nوفي كمان 1.", customers: body.lapsed });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/lapsed");
    const none = await ispExecutor("en", { read, fetchImpl: answer({ ok: true, lapsed: [], expiring: [], partial: false }) as unknown as typeof fetch })({ action: "lapsed", kind: null, value: "" });
    expect(none).toEqual({ ok: true, detail: "Nobody lapsed in the last 90 days.", customers: [] });
  });

  it("finds by a part of the name, and gives the matches to pick from", async () => {
    const matches = [{ username: "a", name: "Test One" }, { username: "b", name: "Test Two" }];
    const fetchImpl = answer({ ok: true, found: 12, matches });
    const result = await ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch })({ action: "find", kind: "name", value: "Test" });
    expect(result).toEqual({ ok: true, detail: "12 found, the first 2:\na - Test One\nb - Test Two", customers: matches });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://visionex.app/internal/media/isp/find");
    expect(JSON.parse(String(init.body))).toMatchObject({ kind: "name", value: "Test" });
    const nobody = await ispExecutor("ar", { read, fetchImpl: answer({ ok: true, found: 0, matches: [] }) as unknown as typeof fetch })({ action: "find", kind: "name", value: "Nobody" });
    expect(nobody).toEqual({ ok: true, detail: "ما لقيت زبون بهالاسم." });
    // A search is by name: by username it is not a search.
    expect(await ispExecutor("en", { read, fetchImpl: answer({}) as unknown as typeof fetch })({ action: "find", kind: "username", value: "x" })).toEqual({ ok: false, reason: "unsupported" });
  });

  it("words the password once, for one exact username, on its own route", async () => {
    const fetchImpl = answer({ ok: true, found: 1, username: "cust1", name: "Test One", password: "Secret123" });
    const result = await ispExecutor("en", { read, fetchImpl: fetchImpl as unknown as typeof fetch })({ action: "showpass", kind: "username", value: "cust1" });
    expect(result).toEqual({ ok: true, detail: "Username: cust1\nName: Test One\nPassword: Secret123" });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://visionex.app/internal/media/isp/password");
    expect(await ispExecutor("en", { read, fetchImpl: answer({ ok: true, found: 0 }) as unknown as typeof fetch })({ action: "showpass", kind: "username", value: "x" })).toEqual({ ok: false, reason: "not_found" });
    expect(await ispExecutor("en", { read, fetchImpl: answer({ ok: false, reason: "no_password" }) as unknown as typeof fetch })({ action: "showpass", kind: "username", value: "x" })).toMatchObject({ ok: false });
    expect(ISP_ROUTES["/isp/lapsed"]).toEqual({ bridge: "/lapsed", kinds: [] });
    expect(ISP_ROUTES["/isp/find"]).toEqual({ bridge: "/find", kinds: ["name"] });
    expect(ISP_ROUTES["/isp/password"]).toEqual({ bridge: "/password", kinds: ["username"] });
  });
});
