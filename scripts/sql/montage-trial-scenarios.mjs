// 20261202000000 - the free week's one montage of each kind, executed in PGlite.
//
//   npm i --no-save @electric-sql/pglite
//   node scripts/sql/montage-trial-scenarios.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
await db.exec(`
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
  CREATE TABLE public.whatsapp_identities (wa_phone text PRIMARY KEY, user_id uuid);
  -- Stand-in for the real plan resolution: the plan is whatever the test table says.
  CREATE TABLE public.plans_stub (user_id uuid PRIMARY KEY, plan text);
  CREATE FUNCTION public.plan_for_user(_u uuid) RETURNS text LANGUAGE sql STABLE AS
    $$ SELECT coalesce((SELECT plan FROM public.plans_stub WHERE user_id = _u), 'none') $$;
`);
const read = (name) => readFileSync(`supabase/migrations/${name}`, "utf8");
await db.exec(read("20261104000300_trial_local_features.sql"));
const sql = read("20261202000000_montage_free_trial.sql");
await db.exec(sql);
await db.exec(sql); // re-runnable

let fail = 0;
const expect = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const call = async (fn, ...args) =>
  (await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) as v`, args)).rows[0].v;
const mk = async (phone, plan) => {
  const id = (await db.query("INSERT INTO auth.users DEFAULT VALUES RETURNING id")).rows[0].id;
  await db.query("INSERT INTO public.whatsapp_identities VALUES ($1,$2)", [phone, id]);
  if (plan) await db.query("INSERT INTO public.plans_stub VALUES ($1,$2)", [id, plan]);
  return id;
};

const trial = await mk("96170000001", "free_trial");
let s = await call("montage_trial_state", "96170000001");
expect("a new free week has one of each", s.status === "ok" && s.audio === 1 && s.video === 1);
expect("WhatsApp takes the audio try once", (await call("trial_local_take", "96170000001", "montage_audio")).status === "ok");
expect("the second is refused", (await call("trial_local_take", "96170000001", "montage_audio")).status === "exhausted");
expect("the website sees the same count", (await call("montage_trial_take", trial, "montage_audio")).status === "exhausted");
s = await call("montage_trial_state", "96170000001");
expect("video is counted on its own", s.audio === 0 && s.video === 1);
expect("the website takes the video try", (await call("montage_trial_take", trial, "montage_video")).status === "ok");
expect("WhatsApp sees it too", (await call("trial_local_take", "96170000001", "montage_video")).status === "exhausted");
await db.query("select public.montage_trial_release($1,'montage_video')", [trial]);
expect("a failed render hands the try back", (await call("montage_trial_state", "96170000001")).video === 1);
await db.query("select public.montage_trial_release($1,'montage_video')", [trial]);
expect("handing back twice never makes a second try",
  (await call("montage_trial_take", trial, "montage_video")).status === "ok" &&
  (await call("montage_trial_take", trial, "montage_video")).status === "exhausted");
expect("the website's functions reach only the montage tries",
  (await call("montage_trial_take", trial, "office")).status === "not_trial");
await call("trial_local_take", "96170000001", "office");
await db.query("select public.montage_trial_release($1,'office')", [trial]);
expect("and cannot hand back another feature",
  (await db.query("select used from public.trial_local_usage where user_id=$1 and feature='office'", [trial])).rows[0].used === 1);
expect("the earlier features keep their limits", (await call("trial_local_take", "96170000001", "office")).limit === 3);

const racer = await mk("96170000002", "free_trial");
const burst = await Promise.all(Array.from({ length: 12 }, () => call("montage_trial_take", racer, "montage_audio")));
expect("12 requests at once grant exactly one", burst.filter((x) => x.status === "ok").length === 1);

for (const [phone, plan] of [["96170000003", "basic"], ["96170000004", "none"], ["96170000005", "admin"]]) {
  const id = await mk(phone, plan);
  expect(`not_trial for ${plan}`,
    (await call("montage_trial_state", phone)).status === "not_trial" &&
    (await call("montage_trial_take", id, "montage_audio")).status === "not_trial" &&
    (await call("trial_local_take", phone, "montage_audio")).status === "not_trial");
}
for (const phone of ["96170099999", ""]) {
  expect(`not_trial for ${phone || "(empty)"}`, (await call("montage_trial_state", phone)).status === "not_trial");
}
expect("not_trial for no user", (await call("montage_trial_take", null, "montage_audio")).status === "not_trial");

const can = async (role, sig) => (await db.query(`select has_function_privilege('${role}', '${sig}', 'EXECUTE') as ok`)).rows[0].ok;
for (const sig of ["public.montage_trial_state(text)", "public.montage_trial_take(uuid, text)",
  "public.montage_trial_release(uuid, text)", "public.trial_local_limit(text)"]) {
  expect(`${sig}: service_role only`, (await can("service_role", sig)) && !(await can("anon", sig)) && !(await can("authenticated", sig)));
}

console.log(fail ? `\n${fail} FAILED` : "\nall passed");
process.exit(fail ? 1 : 0);
