// Row-level security, executed as real roles in PGlite.
//
//   npm i --no-save @electric-sql/pglite
//   node scripts/sql/rls-authorization-scenarios.mjs
//
// Replays every migration in supabase/migrations over minimal Supabase stubs
// (auth schema, roles, default privileges as Supabase sets them) and then drives
// the sensitive tables as anonymous, user A, user B and an admin. Synthetic users
// only; no network, no credentials.
//
// What it proves, per table: who can read which rows, and who can write at all.
// It then MUTATES one policy at a time (turns an owner-only SELECT into
// `USING (true)`, or hands the write privilege to `authenticated`) and requires
// the matrix to go red, so a pass cannot be vacuous.
//
// FUNCTION COVERAGE (this is not full authorization coverage). SECURITY DEFINER
// functions that write user_points / credit_wallets / user_subscriptions and that
// anon or authenticated can still EXECUTE after the hardening migrations:
//   exercised here:  admin_adjust_vx, admin_grant_points, admin_user_balances, award_points, spend_vx,
//                    settle_file_conversion, refund_stale_file_conversions
//   privilege only:  system_deduct_vx, billing_grant_credits/consume/refund,
//                    arcade_append_vx, vx_balance (no EXECUTE for anon/authenticated)
//   NOT exercised:   approve_subscription_order, approve_vx_coin_order,
//                    charge_file_conversion, subscribe_radio, subscribe_tv,
//                    award_academy_xp, award_library_xp, award_kids_xp,
//                    award_kids_coins, buy_kids_item, claim_kids_gift,
//                    purchase_kids_product, kids_coin_balance, get_leaderboard,
//                    get_kids_world_stats, vx_account_parity_detail,
//                    vx_wallet_migration_report, vx_wallet_parity_report
//   Also not exercised: the vx_reserve / vx_settle / vx_release family and
//   ivx_*, plan_for_user (no EXECUTE for the public roles; not asserted), the
//   Edge Functions that call these with the service role, and every function
//   that lives only in a migration PGlite cannot replay.
//
// Not every migration replays in PGlite (no pg_cron, pgvector, pgcrypto, a
// realtime publication). Those files fail and are skipped; the tables this script
// depends on are checked to exist, and the count of skipped files is printed.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadLibrarySavedTables, ACCESSIBLE_BOOK, HIDDEN_BOOK } from "./library-saved-tables.mjs";

const dir = resolve(process.argv[2] ?? "supabase/migrations");
const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin; create role supabase_admin nologin;
  create schema auth; create schema extensions; create schema storage; create schema realtime; create schema vault;
  create table auth.users(id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', created_at timestamptz default now(), email_confirmed_at timestamptz, phone text, raw_app_meta_data jsonb default '{}', last_sign_in_at timestamptz);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true),''),'anon') $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
  create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name,'/') $$;
  create function storage.filename(name text) returns text language sql as $$ select name $$;
  grant usage on schema public, auth, extensions, storage to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`);

// The two privilege-hardening migrations are what take EXECUTE away from anon and
// authenticated on the money and admin functions. They name functions that live in
// migrations PGlite cannot replay, so on their own they abort and the replayed
// database would keep Supabase's default "everyone may execute". Without them the
// function checks below would test a schema production does not have. For these
// two files only, create a do-nothing stand-in for each function they name and
// retry. The stand-ins are never called; they exist so the REVOKE statements run.
const HARDENING = /^(20260906000000_rpc_execute_isolation|20261017000000_rpc_and_storage_least_privilege)\.sql$/;
async function standIn(msg) {
  let m = msg.match(/no function named public\.(\w+) exists/);
  if (m) { await db.exec(`create function public.${m[1]}() returns void language sql as 'select 1'`); return m[1]; }
  m = msg.match(/function public\.(\w+)\(([^)]*)\) does not exist/);
  if (m) {
    const args = m[2].split(",").map((s, i) => `a${i} ${s.trim()}`).join(",");
    await db.exec(`create function public.${m[1]}(${args}) returns void language sql as 'select 1'`);
    return m[1];
  }
  return null;
}

let applied = 0;
let skipped = 0;
const hardeningApplied = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
  const sql = readFileSync(`${dir}/${f}`, "utf8");
  for (let attempt = 0; attempt < 50; attempt++) {
    try { await db.exec(sql); applied++; if (HARDENING.test(f)) hardeningApplied.push(f); break; } catch (e) {
      const stub = HARDENING.test(f) ? await standIn(String(e.message).split("\n")[0]) : null;
      if (!stub) { skipped++; break; }
    }
  }
}
console.log(`migrations replayed: ${applied} applied, ${skipped} skipped (PGlite lacks pg_cron/pgvector/pgcrypto/realtime)`);
if (hardeningApplied.length !== 2) {
  console.log(`FAIL  the privilege-hardening migrations did not both replay (${hardeningApplied.length}/2); the function checks would test the wrong schema`);
  process.exit(1);
}

const REQUIRED = ["user_points", "credit_wallets", "user_subscriptions", "notifications", "profiles", "user_roles", "whatsapp_conversations"];
for (const t of REQUIRED) {
  const r = await db.query("select c.relrowsecurity rls from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=$1", [t]);
  if (!r.rows[0]) { console.log(`FAIL  table public.${t} did not replay; the matrix cannot run`); process.exit(1); }
  if (!r.rows[0].rls) { console.log(`FAIL  row level security is OFF on public.${t}`); process.exit(1); }
}

// voice_room_members is created by a migration that also touches the realtime
// publication, so it does not replay. cleanup_voice_room needs only these columns.
await db.exec(`create table if not exists public.voice_room_members(
  room_id uuid not null references public.voice_rooms(id) on delete cascade, user_id uuid not null,
  unique (room_id, user_id))`);
await db.exec(`alter table public.voice_room_members
  add column if not exists joined_at timestamptz not null default now(),
  add column if not exists last_seen_at timestamptz not null default now()`);
// The leave trigger sits on that table, so it is attached again from its latest definition.
const presence = readFileSync(`${dir}/20260626090000_voice_room_presence_cleanup.sql`, "utf8");
await db.exec(presence.match(/CREATE OR REPLACE FUNCTION public\.handle_voice_room_member_leave[\s\S]*?\$\$;/)[0]);
await db.exec(`create trigger on_voice_room_member_leave after delete on public.voice_room_members
  for each row execute function public.handle_voice_room_member_leave()`);

// The storage stub is a bare table; give it what Supabase gives storage.objects so
// the replayed policies are enforced.
await db.exec(`alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to anon, authenticated`);

// The research-project migration does not replay either (pgvector). The invite
// needs these columns, and the editor check is taken from that migration as written.
await db.exec(`
  create table if not exists public.library_research_projects(id uuid primary key default gen_random_uuid(), owner_id uuid not null, title text not null);
  create table if not exists public.library_research_project_members(
    project_id uuid not null references public.library_research_projects(id) on delete cascade,
    user_id uuid not null, role text not null default 'viewer', primary key (project_id, user_id))`);
const research = readFileSync(`${dir}/20260803000000_library_knowledge_research_platform.sql`, "utf8");
await db.exec(research.match(/CREATE OR REPLACE FUNCTION public\.is_library_research_project_editor[\s\S]*?\$\$;/)[0]);
// The replay ran before these tables existed, so the later rewrite of the invite is
// applied again on top of the original, in migration order.
await db.exec(research.match(/CREATE OR REPLACE FUNCTION public\.invite_to_library_research_project[\s\S]*?\$\$;/)[0]);
for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql") && x > "20260803000000").sort()) {
  const later = readFileSync(`${dir}/${f}`, "utf8")
    .match(/CREATE OR REPLACE FUNCTION public\.invite_to_library_research_project[\s\S]*?\$\$;[\s\S]*?TO authenticated, service_role;/);
  if (later) await db.exec(later[0]);
}

const savedTables = await loadLibrarySavedTables(db);
console.log(`library saved-result tables loaded from their migrations: ${savedTables.length}`);

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const A = U(1), B = U(2), ADMIN = U(3);

async function seed() {
  // Creating the auth user fires the project's own signup triggers (profile,
  // wallet, welcome rows). Create the users first, then clear whatever those
  // triggers made, so every probe starts from exactly the rows seeded below.
  await db.exec(`
    insert into auth.users(id,email) values ('${A}','a@example.test'),('${B}','b@example.test'),('${ADMIN}','admin@example.test') on conflict do nothing;
    delete from public.user_roles where user_id in ('${A}','${B}','${ADMIN}');
    delete from public.user_points where user_id in ('${A}','${B}');
    delete from public.credit_wallets where user_id in ('${A}','${B}');
    delete from public.user_subscriptions where user_id in ('${A}','${B}');
    delete from public.notifications where user_id in ('${A}','${B}');
    delete from public.profiles where user_id in ('${A}','${B}','${ADMIN}');
    delete from public.whatsapp_conversations where wa_phone = '+10000000001';
    insert into public.user_roles(user_id, role) values ('${ADMIN}','admin');
    insert into public.user_points(user_id, points, reason) values ('${A}', 10, 'seed'), ('${B}', 20, 'seed');
    insert into public.credit_wallets(user_id, balance_vx) values ('${A}', 100), ('${B}', 200);
    insert into public.user_subscriptions(user_id, plan_id, status) values ('${A}', 'basic', 'active'), ('${B}', 'pro', 'active');
    insert into public.notifications(user_id, title, body, type) values ('${A}', 'for A', 'x', 'info'), ('${B}', 'for B', 'x', 'info');
    insert into public.profiles(user_id, display_name, status, ban_reason, is_verified) values
      ('${A}', 'A', 'banned', 'abuse', false), ('${B}', 'B', 'active', null, false), ('${ADMIN}', 'Admin', 'active', null, false);
    insert into public.whatsapp_conversations(wa_phone) values ('+10000000001');
    -- saved library results (saved-answer path): one row each for A and B, and one shared cache row
    delete from public.library_librarian_daily_plans where user_id in ('${A}','${B}');
    delete from public.library_flashcard_decks where user_id in ('${A}','${B}');
    delete from public.library_librarian_summaries where user_id in ('${A}','${B}');
    delete from public.library_research_analyses where user_id in ('${A}','${B}');
    delete from public.library_ai_content_cache;
    delete from public.library_ai_chat_sessions;
    delete from public.library_ai_summaries;
    insert into public.library_librarian_daily_plans(user_id, plan_date, motivational_summary) values ('${A}', current_date, 'plan of A'), ('${B}', current_date, 'plan of B');
    insert into public.library_flashcard_decks(user_id, title) values ('${A}', 'deck of A'), ('${B}', 'deck of B');
    insert into public.library_librarian_summaries(user_id, summary_period, period_start, period_end, summary_text) values ('${A}', 'daily', current_date, current_date, 'summary of A'), ('${B}', 'daily', current_date, current_date, 'summary of B');
    insert into public.library_research_analyses(user_id, analysis_type, title, result) values ('${A}', 'research_outline', 'analysis of A', '{}'), ('${B}', 'research_outline', 'analysis of B', '{}');
    insert into public.library_ai_content_cache(content_hash, action, result_text) values ('hash-of-a-private-passage', 'translate', 'a translation somebody asked for');
    insert into public.library_ai_chat_sessions(user_id, book_id, session_id, role, content) values ('${A}', '${ACCESSIBLE_BOOK}', gen_random_uuid(), 'user', 'question of A'), ('${B}', '${ACCESSIBLE_BOOK}', gen_random_uuid(), 'user', 'question of B');
    insert into public.library_ai_summaries(book_id, scope, length, content) values ('${ACCESSIBLE_BOOK}', 'book', 'medium', 'summary of a readable book'), ('${HIDDEN_BOOK}', 'book', 'medium', 'summary of a book the caller may not read');
  `);
}

// Run one statement as a role; returns { rows } or { error }. Writes are
// rolled back so every probe starts from the seed.
async function as(who, sql) {
  const role = who === "anon" ? "anon" : who === "SERVICE" ? "service_role" : "authenticated";
  const sub = who === "anon" || who === "SERVICE" ? "" : { A, B, ADMIN }[who];
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub','${sub}',true), set_config('request.jwt.claim.role','${role}',true);`);
    const r = await db.query(sql);
    return { rows: r.rows, count: r.affectedRows ?? r.rows.length };
  } catch (e) {
    return { error: e.message.split("\n")[0] };
  } finally {
    await db.exec("rollback");
  }
}

// Call one statement as a role, then read the state back as the table owner in
// the same transaction, then roll everything back. This is what separates "the
// call was refused" from "the call ran and changed someone's balance": a refusal
// that still moved points would show in `after`.
async function probe(who, callSql, stateSql) {
  const role = who === "anon" ? "anon" : who === "SERVICE" ? "service_role" : "authenticated";
  const sub = who === "anon" || who === "SERVICE" ? "" : { A, B, ADMIN }[who];
  let call;
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}; select set_config('request.jwt.claim.sub','${sub}',true), set_config('request.jwt.claim.role','${role}',true);`);
    await db.exec("savepoint probe_call");
    try { call = { rows: (await db.query(callSql)).rows }; } catch (e) { call = { error: e.message.split("\n")[0] }; await db.exec("rollback to savepoint probe_call"); }
    await db.exec("reset role");
    const state = (await db.query(stateSql)).rows[0]?.v;
    return { ...call, state: Number(state) };
  } finally {
    await db.exec("rollback");
  }
}
const sumPoints = (id) => `select coalesce(sum(points),0) v from public.user_points where user_id='${id}'`;
const canExec = async (who, sig) => (await db.query(`select has_function_privilege('${who}', '${sig}', 'execute') v`)).rows[0].v;

async function matrix() {
  const out = [];
  const check = (label, cond) => out.push({ label, ok: !!cond });
  const sees = async (who, table, col, val) => ((await as(who, `select 1 from public.${table} where ${col}='${val}'`)).rows ?? []).length;
  const wrote = async (who, sql) => { const r = await as(who, sql); return !r.error && (r.count ?? 0) > 0; };

  for (const [table, col] of [["user_points", "user_id"], ["credit_wallets", "user_id"], ["user_subscriptions", "user_id"], ["notifications", "user_id"], ["profiles", "user_id"]]) {
    check(`${table}: A reads own row`, (await sees("A", table, col, A)) === 1);
    check(`${table}: A cannot read B's row`, (await sees("A", table, col, B)) === 0);
    check(`${table}: anonymous reads nothing`, (await sees("anon", table, col, A)) === 0);
  }
  check("profiles: admin reads another user's profile", (await sees("ADMIN", "profiles", "user_id", A)) === 1);
  check("notifications: admin can see everyone's notifications", (await sees("ADMIN", "notifications", "user_id", B)) === 1);

  // Money and entitlement tables are written by the server only.
  check("user_points: A cannot add points to self", !(await wrote("A", `insert into public.user_points(user_id, points, reason) values ('${A}', 1000000, 'x') returning 1`)));
  check("user_points: A cannot edit own points", !(await wrote("A", `update public.user_points set points = 1000000 where user_id='${A}' returning 1`)));
  check("user_points: A cannot delete own history", !(await wrote("A", `delete from public.user_points where user_id='${A}' returning 1`)));
  check("credit_wallets: A cannot raise own balance", !(await wrote("A", `update public.credit_wallets set balance_vx = 999999 where user_id='${A}' returning 1`)));
  check("credit_wallets: A cannot create a wallet row", !(await wrote("A", `insert into public.credit_wallets(user_id, balance_vx) values ('${U(9)}', 5) returning 1`)));
  check("user_subscriptions: A cannot upgrade own plan", !(await wrote("A", `update public.user_subscriptions set plan_id='business' where user_id='${A}' returning 1`)));
  check("user_subscriptions: A cannot grant self a subscription", !(await wrote("A", `insert into public.user_subscriptions(user_id, plan_id, status) values ('${U(9)}','pro','active') returning 1`)));
  check("user_subscriptions: anonymous cannot write", !(await wrote("anon", `update public.user_subscriptions set status='active' returning 1`)));

  // Other people's rows: refused for writes, not just invisible for reads.
  check("user_points: A cannot edit B's points", !(await wrote("A", `update public.user_points set points = 0 where user_id='${B}' returning 1`)));
  check("user_points: A cannot delete B's history", !(await wrote("A", `delete from public.user_points where user_id='${B}' returning 1`)));
  check("user_points: A cannot insert a row for B", !(await wrote("A", `insert into public.user_points(user_id, points, reason) values ('${B}', -20, 'x') returning 1`)));
  check("credit_wallets: A cannot edit B's balance", !(await wrote("A", `update public.credit_wallets set balance_vx = 0 where user_id='${B}' returning 1`)));
  check("credit_wallets: A cannot delete B's wallet", !(await wrote("A", `delete from public.credit_wallets where user_id='${B}' returning 1`)));
  check("user_subscriptions: A cannot cancel B's plan", !(await wrote("A", `update public.user_subscriptions set status='cancelled' where user_id='${B}' returning 1`)));
  check("user_subscriptions: A cannot delete B's plan", !(await wrote("A", `delete from public.user_subscriptions where user_id='${B}' returning 1`)));
  check("user_subscriptions: A cannot delete own plan", !(await wrote("A", `delete from public.user_subscriptions where user_id='${A}' returning 1`)));
  // Anonymous writes, on every table the matrix covers.
  for (const [table, ins, upd] of [
    ["user_points", `insert into public.user_points(user_id, points, reason) values ('${A}', 5, 'x') returning 1`, `update public.user_points set points = 0 returning 1`],
    ["credit_wallets", `insert into public.credit_wallets(user_id, balance_vx) values ('${U(9)}', 5) returning 1`, `update public.credit_wallets set balance_vx = 0 returning 1`],
    ["user_subscriptions", `insert into public.user_subscriptions(user_id, plan_id, status) values ('${U(9)}','pro','active') returning 1`, `update public.user_subscriptions set status='active' returning 1`],
  ]) {
    check(`${table}: anonymous cannot insert`, !(await wrote("anon", ins)));
    check(`${table}: anonymous cannot update`, !(await wrote("anon", upd)));
    check(`${table}: anonymous cannot delete`, !(await wrote("anon", `delete from public.${table} returning 1`)));
  }

  // SECURITY DEFINER functions are the real write path for money. Table policies
  // do not apply inside them, so each one needs its own proof.
  // 1. Functions that act on ANY user are not callable by the public roles at all.
  for (const sig of ["system_deduct_vx(uuid,integer,text)", "billing_grant_credits(uuid,integer,text,text)", "billing_consume(uuid,text,text,uuid,text,text,jsonb)", "billing_refund(uuid,text,text)", "arcade_append_vx(uuid,integer,text,text,text,text)", "vx_balance(uuid)"]) {
    check(`${sig.split("(")[0]}: no EXECUTE for anon`, !(await canExec("anon", `public.${sig}`)));
    check(`${sig.split("(")[0]}: no EXECUTE for authenticated`, !(await canExec("authenticated", `public.${sig}`)));
  }
  const deduct = `select public.system_deduct_vx('${B}', 5, 'probe')`;
  const asA = await probe("A", deduct, sumPoints(B));
  check("system_deduct_vx: A cannot deduct from B (refused, balance untouched)", !!asA.error && asA.state === 20);
  const asAnon = await probe("anon", deduct, sumPoints(B));
  check("system_deduct_vx: anonymous cannot deduct from B (refused, balance untouched)", !!asAnon.error && asAnon.state === 20);
  const asService = await probe("SERVICE", deduct, sumPoints(B));
  check("system_deduct_vx: the service role can (the intended server path works)", !asService.error && asService.state === 15);
  // 2. Admin functions: refused for ordinary users and anonymous, work for an admin.
  const grant = `select public.admin_grant_points('${B}', 1000, 'probe')`;
  const adjust = `select public.admin_adjust_vx('b@example.test', 1000, 'probe')`;
  const grantA = await probe("A", grant, sumPoints(B));
  check("admin_grant_points: A refused, B untouched", !!grantA.error && grantA.state === 20);
  const grantAnon = await probe("anon", grant, sumPoints(B));
  check("admin_grant_points: anonymous refused, B untouched", !!grantAnon.error && grantAnon.state === 20);
  const adjA = await probe("A", adjust, sumPoints(B));
  check("admin_adjust_vx: A refused, B untouched", adjA.state === 20 && (adjA.error || adjA.rows?.[0]?.admin_adjust_vx?.success === false));
  check("admin_grant_points: an admin can (positive control)", (await probe("ADMIN", grant, sumPoints(B))).state === 1020);
  // 3. Self-service functions: they act on auth.uid() and nobody else.
  const spend = (n) => `select public.spend_vx(${n}, 'probe item', 'item', 'probe')`;
  const spendA = await probe("A", spend(4), sumPoints(A));
  check("spend_vx: A can spend own VX (positive control)", !spendA.error && spendA.state === 6);
  check("spend_vx: B's balance is not touched by A spending", (await probe("A", spend(4), sumPoints(B))).state === 20);
  const over = await probe("A", spend(11), sumPoints(A));
  check("spend_vx: A cannot overspend (refused, balance untouched)", !!over.error && over.state === 10);
  const neg = await probe("A", spend(-5), sumPoints(A));
  check("spend_vx: a negative amount cannot mint points", !!neg.error && neg.state === 10);
  const spendAnon = await probe("anon", spend(1), sumPoints(A));
  check("spend_vx: anonymous refused", !!spendAnon.error && spendAnon.state === 10);
  const award = (p, r) => `select public.award_points(${p}, '${r}')`;
  const big = await probe("A", award(1000000, "Daily login bonus"), sumPoints(A));
  check("award_points: A cannot award above the cap", !!big.error && big.state === 10);
  const forged = await probe("A", award(5, "made up reason"), sumPoints(A));
  check("award_points: an unknown reason is refused", !!forged.error && forged.state === 10);
  const anonAward = await probe("anon", award(5, "Daily login bonus"), sumPoints(A));
  check("award_points: anonymous refused", !!anonAward.error && anonAward.state === 10);
  const fcA = await probe("A", `select public.settle_file_conversion('${U(77)}'::uuid, false)`, sumPoints(A));
  check("settle_file_conversion: A cannot refund a charge that is not theirs", !!fcA.error && fcA.state === 10);
  const fcAnon = await probe("anon", `select public.refund_stale_file_conversions()`, sumPoints(A));
  check("refund_stale_file_conversions: anonymous refused", !!fcAnon.error && fcAnon.state === 10);

  // admin_user_balances: the totals the admin user list shows. An admin session cannot
  // read other users' user_points rows (no admin policy), which is why it exists.
  check("user_points: an admin session reads none of the rows (the reason admin_user_balances exists)", (await as("ADMIN", "select 1 from public.user_points")).rows?.length === 0);
  check("admin_user_balances: no EXECUTE for anon", !(await canExec("anon", "public.admin_user_balances()")));
  // service_role holds EXECUTE (the grant list matches the other admin RPCs) but has no
  // auth.uid(), so the admin check inside refuses it: the totals are for an admin session only.
  check("admin_user_balances: the service role holds EXECUTE but is refused by the admin check", await canExec("service_role", "public.admin_user_balances()") && (await as("SERVICE", "select public.admin_user_balances() b")).error === "Admin access required");
  const balAnon = await as("anon", "select public.admin_user_balances() b");
  check("admin_user_balances: anonymous refused", !!balAnon.error);
  const balA = await as("A", "select public.admin_user_balances() b");
  check("admin_user_balances: an ordinary user is refused and gets no data", !!balA.error && !balA.rows?.length);
  const balAdmin = await as("ADMIN", "select public.admin_user_balances() b");
  const totals = balAdmin.rows?.[0]?.b;
  check("admin_user_balances: an admin gets each seeded user's balance, keyed by the right user", !balAdmin.error && totals?.[A] === 10 && totals?.[B] === 20 && Object.keys(totals ?? {}).length === 2);
  // Several rows per user, including a negative one, are summed; a user with no rows is absent.
  await db.exec("begin");
  try {
    await db.exec(`insert into public.user_points(user_id, points, reason) values ('${B}', -5, 't1'), ('${B}', 30, 't2')`);
    // vx_balance is the definition of a balance; read it as the owner, before dropping to the admin role.
    const ref = Object.fromEntries(await Promise.all([A, B, ADMIN].map(async (u) => [u, (await db.query(`select public.vx_balance('${u}') v`)).rows[0].v])));
    await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub','${ADMIN}',true), set_config('request.jwt.claim.role','authenticated',true)`);
    const multi = (await db.query("select public.admin_user_balances() b")).rows[0].b;
    check("admin_user_balances: equals vx_balance() for every user (a user with no rows is absent where vx_balance is 0)", [A, B, ADMIN].every((u) => (multi[u] ?? 0) === ref[u]) && ref[B] === 45);
    check("admin_user_balances: sums several rows per user, negatives included, and omits users with none", multi[B] === 45 && multi[A] === 10 && !(ADMIN in multi));
  } finally { await db.exec("rollback"); }
  const writes = await db.query("select count(*)::int n from public.user_points");
  check("admin_user_balances: read-only, no row was written", writes.rows[0].n === 2);

  // Roles.
  check("user_roles: A cannot make self admin", !(await wrote("A", `insert into public.user_roles(user_id, role) values ('${A}','admin') returning 1`)));
  check("user_roles: A cannot promote an existing row", !(await wrote("A", `update public.user_roles set role='admin' where user_id='${ADMIN}' returning 1`)));
  check("user_roles: A cannot read the admin's role row", (await sees("A", "user_roles", "user_id", ADMIN)) === 0);

  // Profiles: own display fields yes, moderation fields no, other people no.
  check("profiles: A can rename self", await wrote("A", `update public.profiles set display_name='A2' where user_id='${A}' returning 1`));
  check("profiles: A cannot edit B", !(await wrote("A", `update public.profiles set display_name='x' where user_id='${B}' returning 1`)));
  check("profiles: banned A cannot lift own ban", !(await wrote("A", `update public.profiles set status='active', ban_reason=null where user_id='${A}' returning 1`)));
  check("profiles: A cannot self-verify", !(await wrote("A", `update public.profiles set is_verified=true where user_id='${A}' returning 1`)));

  // Notifications: mark own read, nothing else, nobody else's, no forging.
  check("notifications: A can mark own as read", await wrote("A", `update public.notifications set is_read=true where user_id='${A}' returning 1`));
  check("notifications: A cannot touch B's", !(await wrote("A", `update public.notifications set is_read=true where user_id='${B}' returning 1`)));
  check("notifications: A cannot send one to B", !(await wrote("A", `insert into public.notifications(user_id, title, body, type) values ('${B}','phish','x','info') returning 1`)));

  // WhatsApp conversations hold phone numbers: admins only.
  check("whatsapp_conversations: A reads none", (await as("A", "select 1 from public.whatsapp_conversations")).rows?.length === 0);
  check("whatsapp_conversations: anonymous reads none", (await as("anon", "select 1 from public.whatsapp_conversations")).rows?.length === 0);
  check("whatsapp_conversations: admin reads", (await as("ADMIN", "select 1 from public.whatsapp_conversations")).rows?.length === 1);

  // Saved library results: what the saved-answer path may serve is the caller's own, or nothing.
  for (const [table, ownCol] of [
    ["library_librarian_daily_plans", "user_id"], ["library_flashcard_decks", "user_id"],
    ["library_librarian_summaries", "user_id"], ["library_research_analyses", "user_id"], ["library_ai_chat_sessions", "user_id"],
  ]) {
    check(`${table}: A reads A's own row`, (await sees("A", table, ownCol, A)) === 1);
    check(`${table}: A cannot read B's row`, (await sees("A", table, ownCol, B)) === 0);
    check(`${table}: B cannot read A's row`, (await sees("B", table, ownCol, A)) === 0);
    check(`${table}: anonymous reads nothing`, ((await as("anon", `select 1 from public.${table}`)).rows ?? []).length === 0);
    check(`${table}: A cannot write a row as B`, !(await wrote("A", `insert into public.${table}(${ownCol}) select '${B}' returning 1`)));
  }
  check("daily plan: A's select with no filter returns only A's plan, never B's", (await as("A", "select motivational_summary m from public.library_librarian_daily_plans")).rows?.map((r) => r.m).join() === "plan of A");
  // The shared per-book summary cache follows book access: a readable book's summary, never a hidden one's.
  check("library_ai_summaries: a caller gets the summary of a book they may read", (await sees("A", "library_ai_summaries", "book_id", ACCESSIBLE_BOOK)) === 1);
  check("library_ai_summaries: a caller does NOT get the summary of a book they may not read", (await sees("A", "library_ai_summaries", "book_id", HIDDEN_BOOK)) === 0);
  check("library_ai_summaries: anonymous callers are governed by the same access function (no read of the hidden book)", (await sees("anon", "library_ai_summaries", "book_id", HIDDEN_BOOK)) === 0);
  // The shared translate/explain cache is looked up by key by the server, never listed by a caller.
  check("library_ai_content_cache: a signed-in user cannot list it (no policy, no grant)", ((await as("A", "select 1 from public.library_ai_content_cache")).rows ?? []).length === 0 || !!(await as("A", "select 1 from public.library_ai_content_cache")).error);
  check("library_ai_content_cache: a signed-in user cannot read it by hash either", ((await as("A", "select 1 from public.library_ai_content_cache where content_hash='hash-of-a-private-passage'")).rows ?? []).length === 0);
  check("library_ai_content_cache: anonymous cannot read it", ((await as("anon", "select 1 from public.library_ai_content_cache")).rows ?? []).length === 0);
  check("library_ai_content_cache: a signed-in user cannot write to it", !(await wrote("A", "insert into public.library_ai_content_cache(content_hash, action, result_text) values ('x','translate','y') returning 1")));
  check("library_ai_content_cache: the service role (the saved-answer lookup) can read it by hash", ((await as("SERVICE", "select 1 from public.library_ai_content_cache where content_hash='hash-of-a-private-passage'")).rows ?? []).length === 1);

  // Views that run as their owner bypass RLS, so a write grant on one is a write
  // on the base table. Asked of the catalog, so a view added later is covered.
  const definerViews = (await db.query(`
    select c.relname v,
      has_table_privilege('anon', c.oid, 'insert,update,delete') anon_w,
      has_table_privilege('authenticated', c.oid, 'insert,update,delete') auth_w
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'v'
      and coalesce(array_to_string(c.reloptions, ','), '') !~* 'security_invoker=(true|on)'`)).rows;
  check("public views: the owner-rights views were found", definerViews.length >= 5);
  const writable = definerViews.filter((r) => r.anon_w || r.auth_w).map((r) => r.v);
  check(`public views: no owner-rights view is writable by anon or authenticated${writable.length ? ` (${writable.join(", ")})` : ""}`, writable.length === 0);

  // Voice room cleanup: only the departing member, and only a departure empties a room.
  const ROOM = U(900), EMPTY = U(901);
  const rooms = `
    insert into public.voice_rooms(id, owner_id, room_name) values ('${ROOM}','${B}','r'), ('${EMPTY}','${B}','e');
    insert into public.voice_room_members(room_id, user_id) values ('${ROOM}','${B}');`;
  await db.exec(rooms);
  try {
    const left = (room) => `select (select count(*) from public.voice_room_members where room_id='${room}')*10 + (select count(*) from public.voice_rooms where id='${room}') v`;
    const cleanup = (room, user) => `select public.cleanup_voice_room('${room}'::uuid, '${user}'::uuid)`;
    check("cleanup_voice_room: no EXECUTE for anon", !(await canExec("anon", "public.cleanup_voice_room(uuid,uuid)")));
    const anonEmpty = await probe("anon", cleanup(EMPTY, A), left(EMPTY));
    check("cleanup_voice_room: anonymous cannot delete an empty room", !!anonEmpty.error && anonEmpty.state === 1);
    const asOther = await probe("A", cleanup(ROOM, B), left(ROOM));
    check("cleanup_voice_room: A cannot remove B", !!asOther.error && asOther.state === 11);
    const stranger = await probe("A", cleanup(EMPTY, A), left(EMPTY));
    check("cleanup_voice_room: a non-member cannot delete an empty room", !stranger.error && stranger.state === 1);
    const leaving = await probe("B", cleanup(ROOM, B), left(ROOM));
    check("cleanup_voice_room: the last member leaving removes membership and room", !leaving.error && leaving.state === 0);
  } finally {
    await db.exec(`delete from public.voice_rooms where id in ('${ROOM}','${EMPTY}')`);
  }

  // The default rooms are seeded, survive every clean-up path, and only an admin flags one.
  const HALL = "00000000-0000-4000-a000-000000000001";
  const seeded = Number((await db.query("select count(*) v from public.voice_rooms where is_default and is_active and owner_id is null")).rows[0].v);
  check("default rooms: the three are present and open", seeded === 3);
  const hall = `select count(*) v from public.voice_rooms where id='${HALL}'`;
  await db.exec(`insert into public.voice_room_members(room_id, user_id)
    select id, '${A}' from public.voice_rooms where id='${HALL}'`);
  const leftHall = await probe("A", `select public.cleanup_voice_room('${HALL}'::uuid, '${A}'::uuid)`, hall);
  check("default rooms: stays after the last member leaves", !leftHall.error && leftHall.state === 1);
  await db.exec(`delete from public.voice_room_members where room_id='${HALL}'`);
  const swept = await probe("A", "select public.cleanup_stale_voice_rooms()", hall);
  check("default rooms: stays through the stale-room sweep", !swept.error && swept.state === 1);
  const adminDelete = await probe("ADMIN", `delete from public.voice_rooms where id='${HALL}'`, hall);
  check("default rooms: a direct delete leaves it in place", adminDelete.state === 1);
  const MINE = U(902);
  await db.exec(`insert into public.voice_rooms(id, owner_id, room_name) values ('${MINE}','${A}','mine')`);
  try {
    const mine = `select count(*) v from public.voice_rooms where id='${MINE}'`;
    const ownSwept = await probe("A", "select public.cleanup_stale_voice_rooms()", mine);
    check("default rooms: an empty user room is still swept", !ownSwept.error && ownSwept.state === 0);
    check("default rooms: a user cannot flag their own room", !!(await as("A", `update public.voice_rooms set is_default=true where id='${MINE}'`)).error);
    check("default rooms: a user cannot create a flagged room", !!(await as("A", `insert into public.voice_rooms(owner_id, room_name, is_default) values ('${A}','x',true)`)).error);
    check("default rooms: a user can still create an ordinary room", !(await as("A", `insert into public.voice_rooms(owner_id, room_name) values ('${A}','y')`)).error);
    check("default rooms: an admin can unflag one", !(await as("ADMIN", `update public.voice_rooms set is_default=false where id='${HALL}'`)).error);
  } finally {
    await db.exec(`delete from public.voice_rooms where id='${MINE}'`);
  }

  // The admin audit log is written by moderators and admins only.
  const logged = "select count(*) v from public.admin_logs";
  const logCall = "select public.log_admin_action('probe')";
  const logsBefore = Number((await db.query(logged)).rows[0].v);
  const forgedLog = await probe("A", logCall, logged);
  check("log_admin_action: an ordinary user cannot write an audit entry", !!forgedLog.error && forgedLog.state === logsBefore);
  const adminLog = await probe("ADMIN", logCall, logged);
  check("log_admin_action: an admin can", !adminLog.error && adminLog.state === logsBefore + 1);

  // Storage: who may add an object where.
  const put = async (who, bucket, name) => !(await as(who, `insert into storage.objects(bucket_id, name) values ('${bucket}','${name}')`)).error;
  const INST_A = U(910), INST_B = U(911);
  await db.exec(`insert into public.academy_instructors(id, user_id, name) values ('${INST_A}','${A}','a'), ('${INST_B}','${B}','b')`);
  try {
    for (const bucket of ["academy-course-media", "academy-course-files"]) {
      check(`${bucket}: an instructor uploads into their own folder`, await put("A", bucket, `${INST_A}/c/x.pdf`));
      check(`${bucket}: not into another instructor's folder`, !(await put("A", bucket, `${INST_B}/c/x.pdf`)));
      check(`${bucket}: not at the root`, !(await put("A", bucket, "x.pdf")));
      check(`${bucket}: anonymous refused`, !(await put("anon", bucket, `${INST_A}/c/x.pdf`)));
    }
  } finally {
    await db.exec(`delete from public.academy_instructors where id in ('${INST_A}','${INST_B}')`);
  }
  for (const bucket of ["library-book-covers", "library-author-images"]) {
    check(`${bucket}: an ordinary user cannot upload`, !(await put("A", bucket, "x.png")));
    check(`${bucket}: an admin can`, await put("ADMIN", bucket, "x.png"));
  }
  check("contact-attachments: a guest uploads a generated name", await put("anon", "contact-attachments", `${U(5)}.pdf`));
  check("contact-attachments: a guest cannot choose the name", !(await put("anon", "contact-attachments", "visionex-invoice.pdf")));
  check("contact-attachments: no folders", !(await put("anon", "contact-attachments", `a/${U(5)}.pdf`)));

  const bucket = async (id) => (await db.query(`select file_size_limit s, allowed_mime_types m from storage.buckets where id='${id}'`)).rows[0];
  const avatars = await bucket("avatars");
  check("avatars: 2 MB and images only", Number(avatars?.s) === 2097152 && avatars.m?.every((m) => /^image\/(png|jpeg|webp)$/.test(m)));
  const coursework = await bucket("library-group-submissions");
  check("library-group-submissions: a type list with nothing a browser runs", !!coursework?.m?.length && !coursework.m.some((m) => /html|svg|javascript|^(text|image|application)\/\*|^\*/.test(m)));

  // Research invites: capped, and the owner's row cannot be rewritten.
  const PROJECT = U(920);
  await db.exec(`
    insert into public.library_research_projects(id, owner_id, title) values ('${PROJECT}','${B}','p');
    insert into public.library_research_project_members(project_id, user_id, role) values ('${PROJECT}','${B}','owner'), ('${PROJECT}','${A}','editor');`);
  try {
    const call = (email) => `select public.invite_to_library_research_project('${PROJECT}'::uuid, '${email}', 'viewer') r`;
    const ownerRole = `select (role = 'owner')::int v from public.library_research_project_members where project_id='${PROJECT}' and user_id='${B}'`;
    const demote = await probe("A", call("b@example.test"), ownerRole);
    check("research invite: an editor cannot demote the owner", !demote.error && demote.state === 1);
    check("research invite: no EXECUTE for anon", !(await canExec("anon", "public.invite_to_library_research_project(uuid,text,text)")));
    await db.exec(`insert into public.library_invite_attempts(user_id) select '${A}' from generate_series(1, 30)`).catch(() => {});
    const capped = await as("A", call("nobody@example.test"));
    check("research invite: the 31st try of the day is refused", /limit/i.test(capped.error ?? ""));
    await db.exec(`delete from public.library_invite_attempts where user_id='${A}'`).catch(() => {});
    const first = await as("A", call("nobody@example.test"));
    check("research invite: an ordinary try still answers", first.rows?.[0]?.r === false);
    check("research invite: the attempt log is not readable by users", !!(await as("A", "select 1 from public.library_invite_attempts")).error);
  } finally {
    await db.exec(`delete from public.library_research_projects where id='${PROJECT}'`);
    await db.exec("delete from public.library_invite_attempts").catch(() => {});
  }

  const unpinned = (await db.query(`
    select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname='public' and p.proname in ('touch_updated_at','kids_level_for_xp','check_playlist_limit','career_set_updated_at')
      and coalesce(array_to_string(p.proconfig, ','), '') !~ 'search_path='`)).rows;
  check("search_path: the linter's functions are pinned", unpinned.length === 0);
  return out;
}

let fail = 0;
await seed();
const base = await matrix();
for (const r of base) { if (!r.ok) fail++; console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}`); }

// Mutation proof: each change below must turn at least one check red.
const grantDef = (await db.query(`select pg_get_functiondef('public.admin_grant_points(uuid,integer,text)'::regprocedure) d`)).rows[0].d;
const balancesDef = (await db.query(`select pg_get_functiondef('public.admin_user_balances()'::regprocedure) d`)).rows[0].d;
const cleanupDef = (await db.query(`select pg_get_functiondef('public.cleanup_voice_room(uuid,uuid)'::regprocedure) d`)).rows[0].d;
const logDef = (await db.query(`select pg_get_functiondef('public.log_admin_action(text,text,text,jsonb)'::regprocedure) d`)).rows[0].d;
const inviteDef = (await db.query(`select pg_get_functiondef('public.invite_to_library_research_project(uuid,text,text)'::regprocedure) d`)).rows[0].d;
const mutations = [
  ["anyone may upload anywhere in course files again", `create policy zz_up on storage.objects for insert to authenticated with check (bucket_id = 'academy-course-files')`, `drop policy zz_up on storage.objects`],
  ["guests may name contact attachments again", `create policy zz_ct on storage.objects for insert to anon with check (bucket_id = 'contact-attachments')`, `drop policy zz_ct on storage.objects`],
  ["research invite may rewrite the owner", inviteDef.replace(/WHERE m\.role::text <> 'owner'/, ""), inviteDef],
  ["research invite loses its daily cap", inviteDef.replace(/>= 30 THEN/, ">= 1000000 THEN"), inviteDef],
  ["a public view becomes writable by anon again", `grant delete on public.tv_channels_public to anon`, `revoke delete on public.tv_channels_public from anon`],
  ["cleanup_voice_room accepts any caller", cleanupDef.replace(/IF auth\.uid\(\) IS NULL OR[\s\S]*?END IF;/, ""), cleanupDef],
  ["cleanup_voice_room deletes a room without a departure", cleanupDef.replace(/IF NOT FOUND THEN\s+RETURN;\s+END IF;/, ""), cleanupDef],
  ["default rooms can be deleted again", `alter table public.voice_rooms disable trigger voice_rooms_keep_default`, `alter table public.voice_rooms enable trigger voice_rooms_keep_default; insert into public.voice_rooms(id, room_name, is_default, is_active) select ('00000000-0000-4000-a000-00000000000' || n)::uuid, 'r', true, true from generate_series(1, 3) n on conflict do nothing`],
  ["anyone may flag a default room again", `alter table public.voice_rooms disable trigger voice_rooms_guard_default_flag`, `alter table public.voice_rooms enable trigger voice_rooms_guard_default_flag`],
  ["log_admin_action loses its moderator check", logDef.replace(/IF auth\.uid\(\) IS NULL OR[\s\S]*?END IF;/, ""), logDef],
  ["admin_user_balances loses its admin check", balancesDef.replace(/IF NOT public\.has_role\(auth\.uid\(\), 'admin'(::\w+)?\) THEN\s+RAISE EXCEPTION 'Admin access required';\s+END IF;/i, ""), balancesDef],
  ["admin_user_balances executable by anon", `grant execute on function public.admin_user_balances() to anon`, `revoke execute on function public.admin_user_balances() from anon`],
  ["system_deduct_vx executable by authenticated", `grant execute on function public.system_deduct_vx(uuid,integer,text) to authenticated`, `revoke execute on function public.system_deduct_vx(uuid,integer,text) from authenticated`],
  ["user_subscriptions readable by everyone", `drop policy sub_owner_select on public.user_subscriptions; create policy zz_s on public.user_subscriptions for select using (true)`, `drop policy zz_s on public.user_subscriptions; create policy sub_owner_select on public.user_subscriptions for select using (user_id = auth.uid())`],
  // The audit-log call is removed with it: log_admin_action refuses a non-moderator on its own,
  // which is a second lock and would hide that the first one was gone.
  ["admin_grant_points loses its admin check", grantDef.replace(/IF NOT public\.has_role\(auth\.uid\(\), 'admin'(::\w+)?\) THEN\s+RAISE EXCEPTION 'Admin access required';\s+END IF;/i, "").replace(/PERFORM public\.log_admin_action\([\s\S]*?\);/i, ""), grantDef],
  ["user_points readable by everyone", `drop policy "Users can view their own points" on public.user_points; create policy zz_open on public.user_points for select using (true)`, `drop policy zz_open on public.user_points; create policy "Users can view their own points" on public.user_points for select using (auth.uid() = user_id)`],
  ["credit_wallets writable by authenticated", `grant update on public.credit_wallets to authenticated; create policy zz_w on public.credit_wallets for update using (true) with check (true)`, `drop policy zz_w on public.credit_wallets; revoke update on public.credit_wallets from authenticated`],
  ["user_roles insertable by authenticated", `create policy zz_r on public.user_roles for insert with check (true)`, `drop policy zz_r on public.user_roles`],
  ["whatsapp_conversations readable by everyone", `create policy zz_wa on public.whatsapp_conversations for select using (true)`, `drop policy zz_wa on public.whatsapp_conversations`],
  ["library_ai_content_cache readable by every signed-in user (the old policy)", `grant select on public.library_ai_content_cache to authenticated; create policy zz_cc on public.library_ai_content_cache for select to authenticated using (true)`, `drop policy zz_cc on public.library_ai_content_cache; revoke select on public.library_ai_content_cache from authenticated`],
  ["library_ai_chat_sessions readable by everyone", `create policy zz_cs on public.library_ai_chat_sessions for select using (true)`, `drop policy zz_cs on public.library_ai_chat_sessions`],
  ["library_ai_summaries readable without book access", `create policy zz_sm on public.library_ai_summaries for select using (true)`, `drop policy zz_sm on public.library_ai_summaries`],
  ["library_librarian_daily_plans readable by everyone", `create policy zz_dp on public.library_librarian_daily_plans for select using (true)`, `drop policy zz_dp on public.library_librarian_daily_plans`],
];
for (const [name, apply, undo] of mutations) {
  if (apply === undo) { fail++; console.log(`FAIL  mutation "${name}" changed nothing (its pattern no longer matches)`); continue; }
  await db.exec(apply);
  const red = (await matrix()).filter((r) => !r.ok).length;
  await db.exec(undo);
  const detected = red > 0;
  if (!detected) fail++;
  console.log(`${detected ? "PASS" : "FAIL"}  mutation "${name}" turns the matrix red (${red} checks)`);
}
const after = (await matrix()).filter((r) => !r.ok).length;
if (after !== 0) { fail++; console.log(`FAIL  matrix not green again after undoing mutations (${after} red)`); }

console.log(fail ? `\n${fail} failure(s)` : `\nall ${base.length} checks and ${mutations.length} mutation proofs passed`);
process.exit(fail ? 1 : 0);
