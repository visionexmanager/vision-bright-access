// Run on the server by the isp-pi-discover workflow, as root, to learn what PI's
// read endpoints return. Its output goes to a PUBLIC log, so it prints only
// endpoint paths, status codes, field NAMES with their types, the digit pattern
// of dates and the few codes of status-like fields. Never a name, a number, an
// address, a count or any other value. Only the login is a POST.
import { readFileSync } from "node:fs";

const envFile = process.argv[2] ?? "/etc/visionex-isp/isp.env";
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
