import { describe, expect, it } from "vitest";
import { handleResetMac, handleStatus, readOnlyClient, resetMacClient } from "../src/bridge.js";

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
          ? { success: true, body: { online: true, expires_in_days: 26 } }
          : { success: true, body: { data: rows, itemscount: 2 } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });
const token = "k".repeat(64);
const ask = (body: unknown, offered = token) => handleStatus(pi(), token, offered, JSON.stringify(body));

describe("ISP bridge", () => {
  it("answers one exact username, and only that one", async () => {
    const { answer } = await ask({ kind: "username", value: "CUST1" });
    expect(answer).toMatchObject({ ok: true, found: 1, subscriber: { username: "cust1", name: "Test One", status: "ACTIVE", package: "10M", expires: "2027-01-02", online: true, daysLeft: 26 } });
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
    resetMacClient({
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
  const reset = (body: unknown, pi = client(), offered = token) => handleResetMac(pi, token, offered, JSON.stringify(body));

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
