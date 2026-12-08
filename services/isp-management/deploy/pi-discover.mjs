// Run on the server by the isp-pi-discover workflow, as root, to learn what PI's
// read endpoints return. Its output goes to a PUBLIC log, so it prints only
// endpoint paths, status codes, field NAMES with their types, the digit pattern
// of dates and durations and the few codes of status-like fields. Never a name, a number, an
// address, a count or any other value. The login is the only POST, unless the run
// asks for `ping`: then the panel's own Ping is also sent, once, for one subscriber
// who is online. Ping changes nothing. A refusal's sentence is printed with digits
// zeroed, and so are the few places the panel's own public script says "ping".
import { readFileSync } from "node:fs";

const envFile = process.argv.slice(2).find((a) => a.endsWith(".env")) ?? "/etc/visionex-isp/isp.env";
const env = Object.fromEntries(
  readFileSync(envFile, "utf8")
    .split(/\r?\n/)
    .map((l) => /^(PI_BASE_URL|PI_USERNAME|PI_PASSWORD)=(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^(['"])(.*)\1$/, "$2")]),
);
const base = new URL(env.PI_BASE_URL).origin;

const login = await fetch(`${base}/api/token/`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify({ username: env.PI_USERNAME, password: env.PI_PASSWORD }),
  signal: AbortSignal.timeout(20_000),
  redirect: "error",
});
const token = (await login.json().catch(() => null))?.access;
console.log(`login: ${token ? "ok" : "FAILED"}`);
if (!token) process.exit(1);

async function get(path, query = {}) {
  const u = new URL(base + path);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, String(v));
  try {
    const res = await fetch(u, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(20_000), redirect: "error" });
    return { status: res.status, body: res.ok ? await res.json().catch(() => null) : null };
  } catch {
    return { status: 0, body: null };
  }
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const rowsOf = (v) => {
  if (Array.isArray(v)) return v.filter(isObj);
  if (!isObj(v)) return [];
  for (const k of ["results", "data", "body", "items", "users", "rows"]) {
    const inner = rowsOf(v[k]);
    if (inner.length) return inner;
  }
  return [];
};

// A key is a field name only if it looks like one; anything else could be data.
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const CODED = /^(status|state|enabled|active|is_?active|expired|is_?expired|online|is_?online|fup|user_?status|account_?status)$/i;
function shape(v, key = "", depth = 0) {
  if (v === null) return "null";
  if (Array.isArray(v)) return depth > 3 ? "list" : [v.length ? shape(v[0], key, depth + 1) : "empty"];
  if (isObj(v)) {
    const entries = Object.entries(v);
    if (depth > 3 || entries.length > 90) return "object";
    return Object.fromEntries(entries.map(([k, x]) => [FIELD.test(k) ? k : "(other key)", shape(x, k, depth + 1)]));
  }
  if (typeof v === "string" && /^\d{4}-\d\d-\d\d|^\d\d?[/-]\d\d?[/-]\d{4}/.test(v)) return `date ${v.slice(0, 32).replace(/\d/g, "0")}`;
  return typeof v;
}
const report = (label, r) => console.log(`${label} -> ${r.status} ${r.body === null ? "" : JSON.stringify(shape(r.body))}`);

const PANEL = { pageIndex: 1, pageSize: 50, sortField: "username", sortOrder: "asc", usersFilter: "my", status: 0 };
const list = await get("/api/users", PANEL);
report("GET /api/users", list);
const rows = rowsOf(list.body);

const codes = {};
for (const row of rows) {
  for (const [k, v] of Object.entries(row)) {
    if (!CODED.test(k)) continue;
    const plain = typeof v === "boolean" || (typeof v === "number" && Math.abs(v) < 100) || (typeof v === "string" && /^[A-Za-z_ -]{1,20}$/.test(v));
    if (plain) (codes[k] ??= new Set()).add(v);
  }
}
console.log(`status codes: ${JSON.stringify(Object.fromEntries(Object.entries(codes).map(([k, s]) => [k, [...s].slice(0, 8)])))}`);

// Which parameter searches by username? Ask for the last row of the page and see
// whether the answer narrows to it. Only the parameter's name is printed.
const target = rows.at(-1);
const name = target?.username;
const id = target?.id ?? target?.pk ?? target?.user_id;
if (typeof name === "string" && rows.length > 1) {
  for (const p of ["search", "q", "username", "filter", "globalFilter", "searchValue", "searchTerm", "keyword", "query"]) {
    const found = rowsOf((await get("/api/users", { ...PANEL, [p]: name })).body);
    const narrows = found.length > 0 && found.length < rows.length && found.some((r) => r.username === name);
    console.log(`search param "${p}": ${narrows ? "WORKS" : "no"}`);
  }
}

const paths = ["/api/user/", "/api/user/overview/", "/api/user/services/", "/api/user/get_refill_service/", "/api/user/invoices/", "/api/user/refills", "/api/sessions/list"];
for (const path of paths) {
  for (const [param, value] of [["username", name], ["id", id]]) {
    if (value === undefined) continue;
    const r = await get(path, { [param]: value });
    report(`GET ${path} ?${param}`, r);
    if (r.body !== null) break;
  }
}
report("GET /api/me", await get("/api/me"));

// The panel's own totals, if it has them.
for (const path of ["/api/getstats", "/api/counter/statistic", "/api/getmoney"]) report(`GET ${path}`, await get(path));

// How to count who is online. Does one page hold the whole list, what does the
// row's colour mean, and does the list's own `status` filter split by it?
const COLOUR = /^[a-z]{1,12}$/;
const full = await get("/api/users", { ...PANEL, pageSize: 5000 });
const all = rowsOf(full.body);
console.log(`one page holds the whole list: ${all.length > 0 && all.length === full.body?.body?.itemscount ? "yes" : "no"}`);

const byColour = new Map();
for (const row of all) {
  if (typeof row.status !== "string" || !COLOUR.test(row.status) || typeof row.username !== "string") continue;
  byColour.set(row.status, [...(byColour.get(row.status) ?? []), row]);
}
for (const [colour, group] of byColour) {
  const online = new Set();
  const uptime = new Set();
  for (const row of group.slice(0, 6)) {
    const seen = (await get("/api/user/overview/", { username: row.username })).body?.body?.online;
    if (typeof seen === "boolean") online.add(seen);
    const pattern = String(row.uptime ?? "").replace(/\d/g, "0");
    if (/^[0a-z:.,+ -]{0,24}$/i.test(pattern)) uptime.add(pattern);
  }
  console.log(`colour ${colour}: online ${JSON.stringify([...online])} uptime ${JSON.stringify([...uptime])}`);
}

for (let status = 1; status <= 8; status += 1) {
  const found = rowsOf((await get("/api/users", { ...PANEL, status })).body);
  const set = (key) => JSON.stringify([...new Set(found.map((r) => r[key]).filter((v) => (typeof v === "number" && Math.abs(v) < 100) || (typeof v === "string" && COLOUR.test(v))))]);
  console.log(`list status=${status}: ${found.length ? `colours ${set("status")} expired ${set("expired")} blocked ${set("system_blocked")} cancelled ${set("line_cancelled")}` : "empty"}`);
}

// What does Ping answer? Field names and types, and which of a fixed set of
// words its text carries. The subscriber's own names are blanked before the
// reply is looked at, in case it uses one as a key.
if (process.argv.includes("ping")) {
  const subject = all.find((r) => r.status === "green" && typeof r.username === "string");
  if (!subject) console.log("ping: nobody online to try");
  else {
    let status = 0;
    let reply = "";
    try {
      const res = await fetch(`${base}/api/user/bulk/actions/`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ op: "ping", ids: [{ username: subject.username }] }),
        signal: AbortSignal.timeout(60_000),
        redirect: "error",
      });
      status = res.status;
      reply = await res.text();
    } catch {
      /* status stays 0 */
    }
    for (const secret of [subject.username, subject.shortname]) {
      if (typeof secret === "string" && secret.length > 2) reply = reply.split(secret).join("masked");
    }
    let body = null;
    try {
      body = JSON.parse(reply);
    } catch {
      /* not JSON */
    }
    console.log(`ping -> ${status} ${body === null ? "not json" : JSON.stringify(shape(body))}`);
    const text = reply.toLowerCase();
    const WORDS = ["ttl", "time=", "packet", "loss", "received", "transmitted", "unreachable", "timeout", "timed out", "reply", "avg", "min", "max", "offline", "online", "success", "fail", "error", "<br", "\\n"];
    console.log(`ping words: ${JSON.stringify(WORDS.filter((w) => text.includes(w)))}`);
    console.log(`ping success flag: ${typeof body?.success === "boolean" ? body.success : "none"}`);
    // Why it was refused: PI's own sentence, only for a refusal and only if plain.
    const why = body?.success === false && typeof body.message === "string" ? body.message.replace(/\d/g, "0").slice(0, 200) : "";
    if (/^[A-Za-z0 _.,:;'"()\[\]{}?!-]+$/.test(why)) console.log(`ping refusal: ${why}`);
  }

  // How does the panel itself call it? Its script is public: no login is sent.
  const page = async (path) => {
    try {
      const res = await fetch(new URL(path, base), { signal: AbortSignal.timeout(20_000) });
      return res.ok ? await res.text() : "";
    } catch {
      return "";
    }
  };
  const CHUNK = /static\/[A-Za-z0-9_\-./\[\]()%]+?\.js/g;
  const html = await page("/");
  const files = new Set(html.match(CHUNK) ?? []);
  for (const manifest of [...files].filter((f) => f.endsWith("_buildManifest.js"))) {
    for (const f of (await page(`/_next/${manifest}`)).match(CHUNK) ?? []) files.add(f);
  }
  const snippets = new Set();
  for (const file of [...files].slice(0, 200)) {
    const code = await page(`/_next/${file}`);
    for (const found of code.matchAll(/(["'`])(ping|[^"'`\s]{0,60}\/ping\/?)\1/gi)) {
      const around = code.slice(Math.max(0, found.index - 140), found.index + 180);
      snippets.add(around.split(new URL(base).host).join("HOST").replace(/\d{1,3}(\.\d{1,3}){3}/g, "IP").replace(/[^ -~]/g, " "));
      if (snippets.size >= 10) break;
    }
    if (snippets.size >= 10) break;
  }
  console.log(`ping script: ${files.size} files read, ${snippets.size} places`);
  for (const s of snippets) console.log(`ping code: ${s}`);
}
