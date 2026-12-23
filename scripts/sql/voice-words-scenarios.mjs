// Visionex Voice word reports: only a licensed computer sends, only an admin
// decides, and 100 approved words add one month. Executed in PGlite.
//   npm i --no-save @electric-sql/pglite
//   node scripts/sql/voice-words-scenarios.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
await db.exec(`
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE TYPE public.app_role AS ENUM ('admin', 'user');
  CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
    AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;`);
for (const name of ["20261223000000_voice_licenses", "20261224000000_voice_code_resend", "20261225000000_voice_words"]) {
  await db.exec(readFileSync(`supabase/migrations/${name}.sql`, "utf8"));
}
await db.exec(readFileSync("supabase/migrations/20261225000000_voice_words.sql", "utf8")); // re-runnable

let fail = 0, total = 0;
const expect = (label, cond) => { total++; if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0].v;
const ADMIN = "00000000-0000-0000-0000-000000000001";
await db.query("INSERT INTO public.user_roles VALUES ($1, 'admin')", [ADMIN]);
const as = (uid) => db.query("SELECT set_config('test.uid', $1, false)", [uid]);
const buyer = async (phone, device) => {
  const asked = await one("select public.voice_request($1) v", [phone]);
  const sold = await one("select public.voice_decide($1, true, $2) v", [asked.reference, ADMIN]);
  await one("select public.voice_activate($1, $2) v", [sold.code, device]);
  return sold.code;
};
const send = (code, device, word, dialect = "lebanese") =>
  one("select public.voice_submit_word($1,$2,$3,$4,$5,null) v", [code, device, dialect, word, "kasra"]);
const review = (word, yes) => one(
  "select public.voice_review_word((select id from public.voice_words where word = $1 limit 1), $2) v", [word, yes]);
const expiry = async () => new Date(await one("select max(expires_at) v from public.voice_licenses where wa_phone = '961'")).getTime();

const plan = async (phone, name) => {
  const asked = await one("select public.voice_request($1, $2) v", [phone, name]);
  const sold = await one("select public.voice_decide($1, true, $2) v", [asked.reference, ADMIN]);
  return (new Date(sold.expires_at).getTime() - Date.now()) / 86400000;
};
const month = await plan("971", "month");
expect("the monthly plan lasts a month", month > 27 && month < 32);
const year = await plan("972", "year");
expect("the yearly plan lasts a year", year > 364 && year < 367);
await one("select public.voice_request($1, 'year') v", ["973"]);
expect("changing the plan tells the owner again", (await one("select public.voice_request($1, 'month') v", ["973"])).status === "new");
expect("the pending order holds the new price", Number(await one("select price_usd v from public.voice_licenses where wa_phone = '973'")) === 2);

const code = await buyer("961", "device-a");
const other = await buyer("962", "device-b");
expect("another computer cannot send with the code", (await send(code, "device-b", "x")).status === "not_licensed");
expect("a wrong code sends nothing", (await send("VX-0000-0000-0000-0000", "device-a", "x")).status === "not_licensed");
expect("a word is saved", (await send(code, "device-a", "w1")).status === "ok");
expect("the same word again does not count", (await send(code, "device-a", "w1")).status === "duplicate");
await send(other, "device-b", "w1");
await as("00000000-0000-0000-0000-000000000009");
expect("a stranger cannot decide", (await review("w1", true)).error === "no_admin");
await as(ADMIN);
expect("one decision covers everyone who sent it", (await review("w1", true)).decided === 2);
expect("it cannot be decided twice", (await review("w1", false)).error === "already_reviewed");

const before = await expiry();
for (let i = 2; i <= 99; i++) { await send(code, "device-a", `w${i}`); await review(`w${i}`, true); }
expect("99 approved words give nothing yet", (await expiry()) === before);
await send(code, "device-a", "bad"); await review("bad", false);
expect("a rejected word does not count", (await expiry()) === before);
await db.exec("update public.voice_words set created_at = now() - interval '2 days'"); // another day
await send(code, "device-a", "w100");
expect("the 100th approved word adds a month", (await review("w100", true)).free_months === 1);
const days = ((await expiry()) - before) / 86400000;
expect("the month is added to the year", days >= 28 && days <= 31);

await db.exec("delete from public.voice_words");
for (let i = 0; i < 100; i++) await send(code, "device-a", `d${i}`);
expect("at most 100 words a day", (await send(code, "device-a", "one-more")).status === "limit");

// the free month
const trial = (d) => one("select public.voice_trial($1) v", [d]);
const t1 = await trial("device-t");
expect("a new computer gets a month", t1.status === "ok" && /^VX(-[0-9A-F]{4}){4}$/.test(t1.code));
expect("its code works on it", (await one("select public.voice_activate($1,'device-t') v", [t1.code])).status === "ok");
const t2 = await trial("device-t");
expect("reinstalling keeps the same end date", t2.status === "ok" && t2.expires_at === t1.expires_at);
await db.exec("update public.voice_licenses set expires_at = now() - interval '1 day' where trial_device_hash is not null");
expect("after the month there is no second one", (await trial("device-t")).status === "used");
const paid = await buyer("963", "device-t");
expect("paying continues on the same computer", (await send(paid, "device-t", "p1")).status === "ok");
expect("a buyer by phone still gets a new code", (await one("select public.voice_reissue('963') v")).status === "ok");
for (const role of ["anon", "authenticated"]) {
  expect(`${role} cannot start a free month directly`, (await one("select has_function_privilege($1,'public.voice_trial(text)','execute') v", [role])) === false);
}

for (const role of ["anon", "authenticated"]) {
  const can = await one("select has_function_privilege($1, 'public.voice_submit_word(text,text,text,text,text,text)', 'execute') or has_table_privilege($1, 'public.voice_words', 'insert') or has_table_privilege($1, 'public.voice_words', 'update') v", [role]);
  expect(`${role} cannot write words directly`, can === false);
}
expect("anon cannot read or decide", (await one("select has_table_privilege('anon','public.voice_words','select') or has_function_privilege('anon','public.voice_review_word(uuid,boolean)','execute') v")) === false);

console.log(`\n${total - fail}/${total} passed`);
process.exit(fail ? 1 : 0);
