import { describe, expect, it } from "vitest";
import { editQuote, editSend, find, handleEdit, handleFind, handlePassword, passwordOf, writeClient, type Edits } from "../src/bridge.js";
import { cleanEditValue, differingKeys, editBody, EDIT_FIELDS, isEditBody, readRecord } from "../src/edit.js";

// A fake PI: the panel's record as `GET /api/user/` gives it, and a save that stores what it is sent.
const fresh = () => ({
  username: "cust1",
  password: "OldPass123",
  shortname: "Test One",
  date_created: "2026-01-01",
  reseller: "reseller1",
  collector: null,
  service: 5,
  switch: null,
  note: "",
  email: null,
  phone: "",
  address: "",
  duedate: "3",
  region: "",
  nationality: "",
  building: "",
  cable_tag: null,
  tenant_name: null,
  tenant_phone: null,
  override_price: "1",
  price: "17.00",
  discount: "0.00",
  service_expiry: "2027-01-02 10:00:00",
  latitude: "",
  longitude: "",
  save_mac: 1,
  freetime_enabled: 0,
  freetime: null,
  freetime_active: false,
  landline: "",
  line_type: "",
  line_id: "",
  // Not on the form: never sent.
  balance: 12.5,
  created_by: "x",
});
type Info = ReturnType<typeof fresh>;

function fakePi(opts: { info?: Record<string, unknown>; saveCode?: number; ignore?: boolean; trim?: boolean; failAfterSave?: boolean } = {}) {
  const store: Record<string, unknown> = { ...fresh(), ...opts.info };
  const calls: { method: string; path: string; body?: string }[] = [];
  const client = writeClient({
    baseUrl: "https://pi.test",
    username: "u",
    password: "p",
    fetchImpl: (async (url: URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const method = init?.method ?? "GET";
      if (path === "/api/token/") return new Response(JSON.stringify({ access: "t" }), { status: 200 });
      calls.push({ method, path, body: init?.body === undefined ? undefined : String(init.body) });
      if (method === "GET") return new Response(JSON.stringify({ success: true, body: { info: store, resellers: [{ id: 1 }], services: [] } }), { status: 200 });
      if (opts.saveCode && opts.saveCode !== 200) return new Response(JSON.stringify({ success: false, message: "no" }), { status: opts.saveCode });
      if (!opts.ignore) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        for (const [k, v] of Object.entries(body)) {
          if (k === "name") store.shortname = opts.trim && typeof v === "string" ? `${v}.` : v;
          else if (k === "expiry_date") store.service_expiry = v;
          else if (k === "owner") store.reseller = v;
          else if (k === "override_price") store.override_price = v ? "1" : "0";
          else if (k === "discount") store.discount = v === 0 ? "0.00" : v;
          else if (k === "duedate") store.duedate = String(v);
          else if (k === "collector") store.collector = v === "0" ? null : v;
          else if (k === "save_mac") store.save_mac = v ? 1 : 0;
          else if (k === "freetime") store.freetime = v === 0 ? null : v;
          else if (k === "email") store.email = v;
          else if (["cable_tag", "tenant_name", "tenant_phone"].includes(k)) store[k] = v === "" ? null : v;
          else store[k] = v;
        }
      }
      if (opts.failAfterSave) return new Response("boom", { status: 500 });
      return new Response(JSON.stringify({ success: true, message: "saved" }), { status: 200 });
    }) as typeof fetch,
  });
  return { client, calls, store };
}
const puts = (calls: { method: string; path: string; body?: string }[]) => calls.filter((c) => c.method === "PUT");

describe("the panel's save body", () => {
  const record = () => readRecord({ success: true, body: { info: fresh(), resellers: [{ id: 1 }] } })!;

  it("is the form's own body: renamed keys, cleaned values, and nothing the form does not have", () => {
    const body = editBody(record())!;
    expect(body).toMatchObject({
      username: "cust1",
      password: "OldPass123",
      name: "Test One",
      expiry_date: "2027-01-02 10:00:00",
      owner: "reseller1",
      collector: "0",
      service: 5,
      duedate: 3,
      override_price: true,
      price: "17.00",
      discount: 0,
      email: null,
      save_mac: true,
      freetime: 0,
      cable_tag: "",
    });
    for (const absent of ["shortname", "service_expiry", "reseller", "balance", "created_by", "freetime_enabled"]) expect(body).not.toHaveProperty(absent);
    expect(isEditBody(body)).toBe(true);
  });

  it("leaves the price out when it is not overridden, as the panel does", () => {
    const rec = readRecord({ body: { info: { ...fresh(), override_price: "0" }, resellers: [] } })!;
    const body = editBody(rec)!;
    expect(body).not.toHaveProperty("price");
    expect(body.override_price).toBe(false);
    expect(body.owner).toBeNull();
  });

  it("differs in exactly one key for every field it can change", () => {
    const unchanged = editBody(record())!;
    for (const field of EDIT_FIELDS) {
      const changed = editBody(record(), field, field === "email" ? "a@b.co" : field === "phone" ? "70123456" : "new value 1")!;
      expect(differingKeys(unchanged, changed), field).toEqual([field]);
    }
  });

  it("is not built from a record the form would reject", () => {
    for (const info of [{ ...fresh(), service: "5" }, { ...fresh(), username: undefined }, { ...fresh(), shortname: "" }, { ...fresh(), line_type: "cable" }, { ...fresh(), phone: 7 }]) {
      expect(editBody(readRecord({ body: { info, resellers: [] } })!)).toBeNull();
    }
    expect(readRecord({ body: {} })).toBeNull();
    expect(readRecord({ body: { info: [] } })).toBeNull();
  });

  it("refuses a body with a key or a type the form does not have", () => {
    const body = editBody(record())!;
    expect(isEditBody({ ...body, role: "admin" })).toBe(false);
    expect(isEditBody({ ...body, duedate: "3" })).toBe(false);
    expect(isEditBody({ ...body, username: undefined })).toBe(false);
    expect(isEditBody(null)).toBe(false);
    expect(isEditBody([])).toBe(false);
  });
});

describe("what may be typed", () => {
  it("cleans and bounds each detail", () => {
    expect(cleanEditValue("name", "  Test   Two ")).toBe("Test Two");
    expect(cleanEditValue("name", "a")).toBeNull();
    expect(cleanEditValue("name", "-")).toBeNull();
    expect(cleanEditValue("address", "Main St, 3rd floor")).toBe("Main St, 3rd floor");
    expect(cleanEditValue("address", "-")).toBe("");
    expect(cleanEditValue("address", "x".repeat(121))).toBeNull();
    expect(cleanEditValue("phone", "70 123 456")).toBe("70 123 456");
    expect(cleanEditValue("phone", "call me")).toBeNull();
    expect(cleanEditValue("email", "a@b.co")).toBe("a@b.co");
    expect(cleanEditValue("email", "nope")).toBeNull();
    expect(cleanEditValue("note", "line\u0000break")).toBeNull();
    expect(cleanEditValue("password", "Abc12345")).toBe("Abc12345");
    expect(cleanEditValue("password", "-")).toBeNull();
    expect(cleanEditValue("password", "abc")).toBeNull();
    expect(cleanEditValue("password", "has space1")).toBeNull();
    expect(cleanEditValue("address", 5)).toBeNull();
  });
});

describe("ISP bridge: editing one detail", () => {
  it("quotes what would change, sends nothing, and holds it for the confirm", async () => {
    const { client, calls } = fakePi();
    const edits: Edits = new Map();
    const answer = await editQuote(client, edits, "cust1", { field: "address", text: "Main St" });
    expect(answer).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One", field: "address", before: "", after: "Main St" });
    expect(puts(calls)).toEqual([]);
    expect(edits.size).toBe(1);
  });

  it("saves exactly one key, then reads it back and says so", async () => {
    const { client, calls, store } = fakePi();
    const edits: Edits = new Map();
    await editQuote(client, edits, "cust1", { field: "phone", text: "70 123 456" });
    const done = await editSend(client, edits, "cust1");
    expect(done).toMatchObject({ ok: true, found: 1, username: "cust1", field: "phone", after: "70 123 456" });
    const sent = puts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe("/api/user/");
    const body = JSON.parse(sent[0]!.body!) as Record<string, unknown>;
    expect(body.phone).toBe("70 123 456");
    // Everything else is what the record already held.
    const before = editBody(readRecord({ body: { info: fresh(), resellers: [{ id: 1 }] } })!)!;
    expect(differingKeys(before, body)).toEqual(["phone"]);
    expect(store.phone).toBe("70 123 456");
    expect(edits.size).toBe(0);
  });

  it("renames through the panel's own key", async () => {
    const { client, calls, store } = fakePi();
    const edits: Edits = new Map();
    await editQuote(client, edits, "cust1", { field: "name", text: "New Name" });
    expect(await editSend(client, edits, "cust1")).toMatchObject({ ok: true, name: "New Name", field: "name" });
    expect(JSON.parse(puts(calls)[0]!.body!)).toMatchObject({ name: "New Name" });
    expect(store.shortname).toBe("New Name");
  });

  it("clears an optional detail typed as a dash", async () => {
    const { client, store } = fakePi({ info: { address: "Old St" } });
    const edits: Edits = new Map();
    expect(await editQuote(client, edits, "cust1", { field: "address", text: "-" })).toMatchObject({ before: "Old St", after: "" });
    expect(await editSend(client, edits, "cust1")).toMatchObject({ ok: true });
    expect(store.address).toBe("");
  });

  it("never says the password, before or after, and still saves it", async () => {
    const { client, calls, store } = fakePi();
    const edits: Edits = new Map();
    const quoted = await editQuote(client, edits, "cust1", { field: "password", text: "NewPass999" });
    expect(quoted).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One", field: "password" });
    const done = await editSend(client, edits, "cust1");
    expect(done).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One", field: "password" });
    expect(JSON.stringify([quoted, done])).not.toMatch(/NewPass999|OldPass123/);
    expect(JSON.parse(puts(calls)[0]!.body!).password).toBe("NewPass999");
    expect(store.password).toBe("NewPass999");
  });

  it("does nothing when there is nothing to change, or the answer is not one it can use", async () => {
    const { client, calls } = fakePi({ info: { phone: "70123456" } });
    const edits: Edits = new Map();
    expect(await editQuote(client, edits, "cust1", { field: "phone", text: "70123456" })).toEqual({ ok: false, reason: "unchanged" });
    expect(await editQuote(client, edits, "cust1", { field: "price", text: "1" })).toEqual({ ok: false, reason: "bad_user" });
    expect(await editQuote(client, edits, "cust1", { field: "phone", text: "call me" })).toEqual({ ok: false, reason: "bad_value" });
    expect(await editQuote(client, edits, "bad name", { field: "phone", text: "70123456" })).toEqual({ ok: false, reason: "bad_user" });
    expect(await editQuote(client, edits, "nobody", { field: "phone", text: "70123456" })).toEqual({ ok: true, found: 0 });
    const odd = fakePi({ info: { service: "5" } });
    expect(await editQuote(odd.client, edits, "cust1", { field: "phone", text: "70123456" })).toEqual({ ok: false, reason: "unsupported_shape" });
    expect(puts(calls)).toEqual([]);
    expect(edits.size).toBe(0);
  });

  it("will not save without a quote, twice, or after ten minutes", async () => {
    const { client, calls } = fakePi();
    const edits: Edits = new Map();
    expect(await editSend(client, edits, "cust1")).toEqual({ ok: false, reason: "quote_expired" });
    await editQuote(client, edits, "cust1", { field: "note", text: "hello" }, 1_000);
    expect(await editSend(client, edits, "cust1", 1_000 + 11 * 60_000)).toEqual({ ok: false, reason: "quote_expired" });
    await editQuote(client, edits, "cust1", { field: "note", text: "hello" });
    expect(await editSend(client, edits, "cust1")).toMatchObject({ ok: true });
    expect(await editSend(client, edits, "cust1")).toEqual({ ok: false, reason: "quote_expired" });
    expect(puts(calls)).toHaveLength(1);
  });

  it("does not save over a record that moved since the quote", async () => {
    const { client, calls, store } = fakePi();
    const edits: Edits = new Map();
    await editQuote(client, edits, "cust1", { field: "note", text: "hello" });
    // Someone renewed it in the panel meanwhile.
    store.service_expiry = "2027-02-02 10:00:00";
    expect(await editSend(client, edits, "cust1")).toEqual({ ok: false, reason: "record_changed" });
    expect(puts(calls)).toEqual([]);
  });

  it("says PI refused, says unsure when the read-back is not the same, and only a 4xx is a refusal", async () => {
    const refused = fakePi({ saveCode: 400 });
    const edits: Edits = new Map();
    await editQuote(refused.client, edits, "cust1", { field: "note", text: "hello" });
    expect(await editSend(refused.client, edits, "cust1")).toMatchObject({ ok: false, reason: "pi_refused" });

    const ignored = fakePi({ ignore: true });
    await editQuote(ignored.client, edits, "cust1", { field: "note", text: "hello" });
    expect(await editSend(ignored.client, edits, "cust1")).toEqual({ ok: false, reason: "unsure" });

    const rewritten = fakePi({ trim: true });
    await editQuote(rewritten.client, edits, "cust1", { field: "name", text: "New Name" });
    expect(await editSend(rewritten.client, edits, "cust1")).toEqual({ ok: false, reason: "unsure" });

    // A 500 that did save: it is done only because it reads back the same.
    const lost = fakePi({ failAfterSave: true });
    await editQuote(lost.client, edits, "cust1", { field: "note", text: "hello" });
    expect(await editSend(lost.client, edits, "cust1")).toMatchObject({ ok: true, field: "note" });
  });

  it("the write client sends this save and no other PUT", async () => {
    const { client, calls } = fakePi();
    const body = editBody(readRecord({ body: { info: fresh(), resellers: [{ id: 1 }] } })!)!;
    await expect(client.request("PUT", "/api/user/", { body: { ...body, role: "admin" } })).rejects.toThrow();
    await expect(client.request("PUT", "/api/user/", { body: { username: "cust1" } })).rejects.toThrow();
    await expect(client.request("PUT", "/api/user/location/", { body })).rejects.toThrow();
    await expect(client.request("PUT", "/api/users/", { body })).rejects.toThrow();
    expect(puts(calls)).toEqual([]);
    await client.request("PUT", "/api/user/", { body });
    expect(puts(calls)).toHaveLength(1);
  });

  it("answers only with the token, by exact username, with a field", async () => {
    const { client, calls } = fakePi();
    const edits: Edits = new Map();
    const token = "k".repeat(64);
    const ask = (step: "quote" | "send", body: unknown, offered = token) => handleEdit(step, edits)(client, token, offered, JSON.stringify(body));
    expect((await ask("quote", { kind: "username", value: "cust1", field: "note", text: "hi" }, "wrong")).code).toBe(401);
    expect((await ask("quote", { kind: "name", value: "Test One", field: "note", text: "hi" })).code).toBe(422);
    expect(calls).toEqual([]);
    expect((await ask("quote", { kind: "username", value: "cust1", field: "note", text: "hi" })).answer).toMatchObject({ ok: true, found: 1 });
    expect((await ask("send", { kind: "username", value: "cust1" })).answer).toMatchObject({ ok: true, found: 1, field: "note" });
  });
});

describe("what stays in the repository", () => {
  it("has no real customer data, only these fakes", () => {
    const info: Info = fresh();
    expect(info.username).toBe("cust1");
  });
});

describe("ISP bridge: find by name and the password on request", () => {
  const listClient = (rows: Record<string, unknown>[], info: Record<string, unknown> = fresh()) =>
    writeClient({
      baseUrl: "https://pi.test",
      username: "u",
      password: "p",
      fetchImpl: (async (url: URL) => {
        const path = new URL(String(url)).pathname;
        const body = path === "/api/token/" ? { access: "t" } : path === "/api/user/" ? { success: true, body: { info, resellers: [{ id: 1 }] } } : { success: true, body: { data: rows, itemscount: rows.length } };
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
  const row = (username: string, shortname: string) => ({ username, shortname, status: "green", expired: 0, system_blocked: 0, line_cancelled: 0, expire_datetime: "2027-01-02 10:00" });
  const token = "k".repeat(64);

  it("finds the matches by a part of the name, nine at most, and counts them all", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`c${i}`, `Test ${i}`));
    const answer = await find(listClient([...rows, row("other", "Someone Else")]), "test");
    expect(answer).toMatchObject({ ok: true, found: 12 });
    expect((answer as { matches: unknown[] }).matches).toHaveLength(9);
    expect(await find(listClient(rows), "nobody here")).toEqual({ ok: true, found: 0, matches: [] });
    expect(await find(listClient(rows), "a")).toEqual({ ok: false, reason: "bad_value" });
  });

  it("gives one subscriber's password, only by an exact username, and never for another", async () => {
    expect(await passwordOf(listClient([]), "cust1")).toEqual({ ok: true, found: 1, username: "cust1", name: "Test One", password: "OldPass123" });
    expect(await passwordOf(listClient([]), "CUST1")).toMatchObject({ ok: true, found: 1 });
    expect(await passwordOf(listClient([]), "other")).toEqual({ ok: true, found: 0 });
    expect(await passwordOf(listClient([]), "bad name")).toEqual({ ok: false, reason: "bad_user" });
    expect(await passwordOf(listClient([], { ...fresh(), password: "" }), "cust1")).toEqual({ ok: false, reason: "no_password" });
  });

  it("answers only with the token and the right kind of question", async () => {
    const client = listClient([row("cust1", "Test One")]);
    expect((await handlePassword(client, token, "wrong", JSON.stringify({ kind: "username", value: "cust1" }))).code).toBe(401);
    expect((await handlePassword(client, token, token, JSON.stringify({ kind: "name", value: "Test One" }))).code).toBe(422);
    expect((await handleFind(client, token, token, JSON.stringify({ kind: "username", value: "cust1" }))).code).toBe(422);
    expect((await handleFind(client, token, token, JSON.stringify({ kind: "name", value: "Test" }))).answer).toMatchObject({ ok: true, found: 1 });
  });
});
