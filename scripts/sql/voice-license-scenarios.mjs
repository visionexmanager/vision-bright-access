// Visionex Voice codes: one computer per code, owner-only decisions, a year at a time.
// Executed in PGlite against the real migration.
//   npm i --no-save @electric-sql/pglite
//   node scripts/sql/voice-license-scenarios.mjs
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
const migration = readFileSync("supabase/migrations/20261223000000_voice_licenses.sql", "utf8");
const resend = readFileSync("supabase/migrations/20261224000000_voice_code_resend.sql", "utf8");
await db.exec(migration);
await db.exec(resend);
await db.exec(resend); // re-runnable

let fail = 0, total = 0;
const expect = (label, cond) => { total++; if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0].v;
const ADMIN = "00000000-0000-0000-0000-000000000001";
await db.query("INSERT INTO public.user_roles VALUES ($1, 'admin')", [ADMIN]);
const request = (p) => one("select public.voice_request($1) v", [p]);
const decide = (r, yes, who = ADMIN) => one("select public.voice_decide($1,$2,$3) v", [r, yes, who]);
const manage = (r, a) => one("select public.voice_manage($1,$2,$3) v", [r, a, ADMIN]);
const activate = (c, d) => one("select public.voice_activate($1,$2) v", [c, d]);

const first = await request("96100000001");
expect("a request is filed", first.status === "new" && /^VV-[0-9A-F]{6}$/.test(first.reference));
expect("asking again reuses it", (await request("96100000001")).reference === first.reference);
expect("a stranger cannot approve", (await decide(first.reference, true, "00000000-0000-0000-0000-000000000009")).error === "no_admin");
const ok = await decide(first.reference, true);
expect("approval returns a code", /^VX(-[0-9A-F]{4}){4}$/.test(ok.code) && ok.renewed === false);
expect("a second tap does nothing", (await decide(first.reference, true)).error === "already_reviewed");
expect("the code is not stored", (await one("select count(*)::int v from public.voice_licenses where code_hash = $1", [ok.code])) === 0);
expect("wrong code", (await activate("VX-0000-0000-0000-0000", "pc-a")).status === "invalid");
expect("first computer", (await activate(ok.code.toLowerCase(), "pc-a")).status === "ok");
expect("same computer again", (await activate(ok.code, "pc-a")).status === "ok");
expect("second computer refused", (await activate(ok.code, "pc-b")).status === "other_device");
await manage(first.reference, "release");
expect("released, the new computer works", (await activate(ok.code, "pc-b")).status === "ok");
const renewal = await decide((await request("96100000001")).reference, true);
expect("renewal keeps the code and adds a year", renewal.renewed === true && !renewal.code
  && new Date(renewal.expires_at) - new Date(ok.expires_at) > 360 * 864e5);
await db.exec("update public.voice_licenses set expires_at = now() - interval '1 day' where status = 'approved'");
expect("expired", (await activate(ok.code, "pc-b")).status === "expired");
await manage(first.reference, "revoke");
expect("revoked", (await activate(ok.code, "pc-b")).status === "revoked");
const no = await request("96100000002");
expect("rejection gives no code", !(await decide(no.reference, false)).code);
// A lost code.
const c = await decide((await request("96100000003")).reference, true);
await activate(c.code, "pc-a");
const again = await one("select public.voice_reissue($1) v", ["96100000003"]);
expect("a buyer gets a new code", again.status === "ok" && again.code !== c.code);
expect("the activated computer keeps renewing", (await activate(c.code, "pc-a")).status === "ok");
expect("the old code activates no other computer", (await activate(c.code, "pc-b")).status === "invalid");
expect("the new code is the same licence, still one computer", (await activate(again.code, "pc-b")).status === "other_device");
await manage(c.reference ?? again.reference, "release");
expect("released, the old code is dead", (await activate(c.code, "pc-a")).status === "invalid");
expect("and the new one activates", (await activate(again.code, "pc-b")).status === "ok");
expect("no purchase, no code", (await one("select public.voice_reissue($1) v", ["96100000009"])).status === "none");
for (const role of ["anon", "authenticated"]) {
  expect(`${role} cannot reissue`, (await one("select has_function_privilege($1, 'public.voice_reissue(text)', 'execute') v", [role])) === false);
}
for (const role of ["anon", "authenticated"]) {
  const can = await one("select has_function_privilege($1, 'public.voice_activate(text,text)', 'execute') or has_table_privilege($1, 'public.voice_licenses', 'select') v", [role]);
  expect(`${role} reaches nothing`, can === false);
}
console.log(`\n${total - fail}/${total}`);
process.exit(fail ? 1 : 0);
