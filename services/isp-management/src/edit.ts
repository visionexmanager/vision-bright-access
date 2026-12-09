/**
 * Editing one detail of a subscriber, the way the panel's own edit page saves it.
 *
 * Read from the page's code, not captured from a live save: the page loads the
 * subscriber with `GET /api/user/?username=`, fills its form from `body.info`,
 * and its save is one `PUT /api/user/` with the whole form. So a change here is
 * the panel's own body, rebuilt from PI's own record with exactly one field
 * different, and nothing else is allowed to differ. When the record is not in
 * the shape the panel's form would accept, nothing is built and nothing is sent.
 *
 * Only details that are not money: name, address, phone, e-mail, note,
 * password, region, nationality, building. The plan has "change speed", the end
 * date has "add days", and price, discount and the rest of billing stay in PI.
 */

export const EDIT_FIELDS = ["name", "address", "phone", "email", "note", "password", "region", "nationality", "building"] as const;
export type EditField = (typeof EDIT_FIELDS)[number];
export const isEditField = (v: unknown): v is EditField => typeof v === "string" && (EDIT_FIELDS as readonly string[]).includes(v);

/** Where the panel's record keeps each one (the name is `shortname`), and what the save body calls it. */
const INFO_KEY: Record<EditField, string> = {
  name: "shortname",
  address: "address",
  phone: "phone",
  email: "email",
  note: "note",
  password: "password",
  region: "region",
  nationality: "nationality",
  building: "building",
};
const BODY_KEY: Record<EditField, string> = { ...INFO_KEY, name: "name" };

const PASSWORD = /^[!-~]{4,32}$/;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/** Those that may be emptied (typed as "-"). The name and the password may not. */
const CLEARABLE: ReadonlySet<EditField> = new Set<EditField>(["address", "phone", "email", "note", "region", "nationality", "building"]);

const LIMIT: Record<EditField, number> = { name: 80, address: 120, phone: 20, email: 254, note: 200, password: 32, region: 60, nationality: 60, building: 60 };

/** What was typed, cleaned and checked for that field; null when it will not do. "" means cleared. */
export function cleanEditValue(field: EditField, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.normalize("NFC").replace(/\s+/g, field === "password" ? "" : " ").trim();
  if (field === "password") return PASSWORD.test(raw.trim()) ? raw.trim() : null;
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
  if (text === "-" && CLEARABLE.has(field)) return "";
  if (!text || [...text].length > LIMIT[field]) return null;
  if (field === "name" && [...text].length < 2) return null;
  if (field === "phone" && !PHONE.test(text)) return null;
  if (field === "email" && !EMAIL.test(text)) return null;
  return text;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const maybe = (ok: (v: unknown) => boolean) => (v: unknown) => v === undefined || ok(v);
const nullable = (ok: (v: unknown) => boolean) => (v: unknown) => v === null || ok(v);

/** The panel form's own checks, key by key. A key not here is not sent. `true` in the second place: it must be present. */
const SHAPE: Record<string, [(v: unknown) => boolean, boolean]> = {
  username: [(v) => isStr(v) && v.length > 0, true],
  password: [(v) => isStr(v) && v.length > 0 && v.length <= 64, true],
  date_created: [maybe(isStr), false],
  name: [(v) => isStr(v) && v.length > 0, true],
  owner: [maybe(nullable(isStr)), false],
  collector: [maybe(nullable((v) => isStr(v) || isNum(v))), false],
  service: [maybe(nullable(isNum)), false],
  switch: [maybe(nullable(isNum)), false],
  note: [maybe(isStr), false],
  email: [(v) => v === null || isStr(v), true],
  phone: [maybe(isStr), false],
  address: [maybe(isStr), false],
  duedate: [isNum, true],
  region: [maybe(isStr), false],
  nationality: [maybe(isStr), false],
  building: [maybe(isStr), false],
  cable_tag: [maybe(isStr), false],
  tenant_name: [maybe(isStr), false],
  tenant_phone: [maybe(isStr), false],
  override_price: [maybe(isBool), false],
  price: [maybe(isStr), false],
  discount: [(v) => isStr(v) || v === 0, false],
  expiry_date: [() => true, false],
  latitude: [maybe(isStr), false],
  longitude: [maybe(isStr), false],
  save_mac: [maybe(isBool), false],
  freetime: [maybe(nullable(isNum)), false],
  freetime_active: [maybe(isBool), false],
  landline: [isStr, false],
  line_type: [(v) => v === "" || v === "fiber" || v === "dsl", false],
  line_id: [isStr, false],
};

/** Whether a save body is one the panel's form could have sent: known keys only, the right types, the required ones present. */
export function isEditBody(body: unknown): body is Obj {
  if (!isObj(body)) return false;
  for (const key of Object.keys(body)) if (!SHAPE[key]) return false;
  return Object.entries(SHAPE).every(([key, [ok, required]]) => (required && !(key in body) ? false : !(key in body) || ok(body[key])));
}

/** The shapes of the panel's record that decide what its form sends. */
export interface PiRecord {
  info: Obj;
  /** The panel only sends the owner of an account when the reseller list is not empty. */
  resellers: boolean;
}

/** `GET /api/user/?username=`'s answer: `body.info`, and whether `body.resellers` has any. Null when it is not that. */
export function readRecord(reply: unknown): PiRecord | null {
  const root = isObj(reply) && isObj(reply.body) ? reply.body : reply;
  if (!isObj(root) || !isObj(root.info)) return null;
  return { info: root.info, resellers: Array.isArray(root.resellers) && root.resellers.length > 0 };
}

const n = (v: unknown): number => Number(v);

/**
 * The panel's save body for this record, with `field` set to `value` (or left as it is).
 * Mirrors the page: the form's defaults from the record, then its own cleanup before the save.
 */
export function editBody(record: PiRecord, field?: EditField, value?: string): Obj | null {
  const { info, resellers } = record;
  const form: Obj = {
    ...info,
    override_price: !!n(info.override_price),
    discount: n(info.discount) ? String(n(info.discount)) : "",
    duedate: info.duedate ? n(info.duedate) : 1,
    collector: info.collector ? String(info.collector) : "0",
    owner: resellers ? info.reseller : null,
    save_mac: !!info.save_mac,
    freetime: info.freetime_enabled ? info.freetime : null,
    landline: info.landline || "",
    line_type: info.line_type || "",
    line_id: info.line_id || "",
    cable_tag: info.cable_tag || "",
    tenant_name: info.tenant_name || "",
    tenant_phone: info.tenant_phone || "",
  };
  if (field) form[INFO_KEY[field]] = value;
  const { service_expiry, override_price, price, shortname, ...rest } = form;
  const body: Obj = { ...rest, override_price, expiry_date: service_expiry, name: shortname };
  if (override_price) {
    body.override_price = override_price;
    body.price = price;
  }
  body.discount = form.discount ? form.discount : 0;
  body.landline = String(form.landline ?? "").replace(/\s+/g, "");
  body.line_type = form.line_type || "";
  body.line_id = form.line_type ? String(form.line_id ?? "").replace(/\s+/g, "").toUpperCase() : "";
  if (body.freetime === null || body.freetime === undefined) body.freetime = 0;
  // Only what the form has: anything else in PI's record is not sent.
  const sent: Obj = {};
  for (const key of Object.keys(SHAPE)) if (key in body && body[key] !== undefined) sent[key] = body[key];
  return isEditBody(sent) ? sent : null;
}

/** What the record holds now for that field, as text ("" when empty). */
export function currentValue(record: PiRecord, field: EditField): string {
  const v = record.info[INFO_KEY[field]];
  return typeof v === "string" ? v : "";
}

/** The save body's key for the one field that may differ. */
export const editBodyKey = (field: EditField): string => BODY_KEY[field];

/** The keys at which two save bodies differ. */
export function differingKeys(a: Obj, b: Obj): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}
