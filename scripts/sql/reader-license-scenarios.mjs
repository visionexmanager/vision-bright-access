// Visionex Reader codes: two computers per code, owner-only decisions, a month or a year at a time.
// Executed in PGlite against the real migration.
//   npm i --no-save @electric-sql/pglite
//   node scripts/sql/reader-license-scenarios.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
await db.exec(`
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE TYPE public.app_role AS ENUM ('admin', 'user');
  CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE
    AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;`);
const migration = readFileSync("supabase/migrations/20261226000000_reader_licenses.sql", "utf8");
await db.exec(migration);
await db.exec(migration); // re-runnable

let fail = 0, total = 0;
const expect = (label, cond) => { total++; if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0].v;
const ADMIN = "00000000-0000-0000-0000-000000000001";
await db.query("INSERT INTO public.user_roles VALUES ($1, 'admin')", [ADMIN]);
const request = (p, plan = "year") => one("select public.reader_request($1,$2) v", [p, plan]);
const decide = (r, yes, who = ADMIN) => one("select public.reader_decide($1,$2,$3) v", [r, yes, who]);
const manage = (r, a) => one("select public.reader_manage($1,$2,$3) v", [r, a, ADMIN]);
const activate = (c, d) => one("select public.reader_activate($1,$2) v", [c, d]);
const price = (r) => one("select price_usd::int v from public.reader_licenses where reference = $1", [r]);

const first = await request("96100000001");
expect("a request is filed", first.status === "new" && /^RR-[0-9A-F]{6}$/.test(first.reference));
expect("asking again reuses it quietly", (await request("96100000001")).status === "pending");
const changed = await request("96100000001", "blind_year");
expect("another plan is the same order, told again", changed.status === "new" && changed.reference === first.reference);
expect("the price follows the plan", (await price(first.reference)) === 30);
expect("an unknown plan is refused", (await request("96100000001", "free")).status === "invalid");
expect("a stranger cannot approve", (await decide(first.reference, true, "00000000-0000-0000-0000-000000000009")).error === "no_admin");
const ok = await decide(first.reference, true);
expect("approval returns a code", /^VR(-[0-9A-F]{4}){4}$/.test(ok.code) && ok.renewed === false);
expect("a second tap does nothing", (await decide(first.reference, true)).error === "already_reviewed");
expect("the code is not stored", (await one("select count(*)::int v from public.reader_licenses where code_hash = $1", [ok.code])) === 0);
expect("wrong code", (await activate("VR-0000-0000-0000-0000", "pc-a")).status === "invalid");
expect("first computer", (await activate(ok.code.toLowerCase(), "pc-a")).status === "ok");
expect("second computer", (await activate(ok.code, "pc-b")).status === "ok");
expect("third computer refused", (await activate(ok.code, "pc-c")).status === "other_device");
expect("a known computer again", (await activate(ok.code, "pc-a")).status === "ok");
const again = await one("select public.reader_reissue($1) v", ["96100000001"]);
expect("a buyer gets a new code", again.status === "ok" && again.code !== ok.code);
expect("an activated computer keeps renewing", (await activate(ok.code, "pc-a")).status === "ok");
expect("the old code activates no other computer", (await activate(ok.code, "pc-c")).status === "invalid");
expect("the new code is the same licence", (await activate(again.code, "pc-c")).status === "other_device");
await manage(first.reference, "release");
expect("released, the old code is dead", (await activate(ok.code, "pc-a")).status === "invalid");
expect("released, a new computer works", (await activate(again.code, "pc-c")).status === "ok");
const renewal = await decide((await request("96100000001", "month")).reference, true);
const added = new Date(renewal.expires_at) - new Date(ok.expires_at);
expect("renewal keeps the code and adds the month", renewal.renewed === true && !renewal.code && added > 27 * 864e5 && added < 32 * 864e5);
await db.exec("update public.reader_licenses set expires_at = now() - interval '1 day' where status = 'approved'");
expect("expired", (await activate(again.code, "pc-c")).status === "expired");
await manage(first.reference, "revoke");
expect("revoked", (await activate(again.code, "pc-c")).status === "revoked");
const month = await decide((await request("96100000002", "month")).reference, true);
const length = new Date(month.expires_at) - Date.now();
expect("a month is a month", length > 27 * 864e5 && length < 32 * 864e5);
const no = await request("96100000003");
expect("rejection gives no code", !(await decide(no.reference, false)).code);
expect("no purchase, no code", (await one("select public.reader_reissue($1) v", ["96100000009"])).status === "none");
for (const role of ["anon", "authenticated"]) {
  const can = await one(`select has_function_privilege($1, 'public.reader_activate(text,text)', 'execute')
    or has_function_privilege($1, 'public.reader_reissue(text)', 'execute')
    or has_function_privilege($1, 'public.reader_request(text,text)', 'execute')
    or has_table_privilege($1, 'public.reader_licenses', 'select')
    or has_table_privilege($1, 'public.reader_devices', 'select') v`, [role]);
  expect(`${role} reaches nothing`, can === false);
}
console.log(`\n${total - fail}/${total}`);
process.exit(fail ? 1 : 0);
