import { describe, expect, it } from "vitest";
import { handleStatus, readOnlyClient } from "../src/bridge.js";

const rows = [
  { id: 1, username: "cust1", name: "Test One", status: "active", expiration: "2027-01-02 10:00:00" },
  { id: 2, username: "cust10", name: "Test Two", status: "expired" },
];
const seen: string[] = [];
const pi = () =>
  readOnlyClient({
    baseUrl: "https://pi.test",
    username: "u",
    password: "p",
    fetchImpl: (async (url: URL, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
      const body = String(url).includes("/api/token/") ? { access: "t" } : { data: rows };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });
const token = "k".repeat(64);
const ask = (body: unknown, offered = token) => handleStatus(pi(), token, offered, JSON.stringify(body));

describe("ISP bridge", () => {
  it("answers one exact username, and only that one", async () => {
    const { answer } = await ask({ kind: "username", value: "CUST1" });
    expect(answer).toMatchObject({ ok: true, found: 1, subscriber: { username: "cust1", status: "ACTIVE", expires: "2027-01-02" } });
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
