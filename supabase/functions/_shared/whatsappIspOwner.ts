// The owner's ISP desk on WhatsApp: `/isp`, a list of actions, then who it is
// for, then a confirm.
//
//   /isp ─▶ list of actions ─▶ username | name ─▶ the identifier ─▶ confirm | reject
//                                                  (reads stop here and run;
//                                                   list actions run on the tap)
//
// Everything here is pure. The webhook loads and stores the one waiting step
// (`whatsapp_isp_pending`), sends what this returns, and runs the executor only
// after a tap on Confirm. Nothing in this file touches a network or a database.
//
// ── Rules this flow keeps ───────────────────────────────────────────────────
//
// * Owner only. The webhook checks the sender against the configured number
//   before any of this is reached; a customer's `/isp` is an ordinary message.
// * Nothing that changes a subscriber happens without a confirm. "status",
//   "ping" and "renewcheck" change nothing, so they run on the identifier. The confirm button
//   carries a nonce that names the one waiting step, so a tap on an old
//   message, or on a step since replaced, does nothing.
// * What the owner types is data. It is validated, bounded, shown back inside
//   the confirm, and never written to a log line.
// * Arabic and English only: the desk is the owner's tool, not a sender feature.

import type { Tappable } from "./whatsappInteractive.ts";

import { ispPayNumber, ispReminderPreview } from "./whatsappIspReminder.ts";

export type IspLang = "ar" | "en";

// The menu: two reads and two starters, and three groups of what is done to a customer.
// A WhatsApp list holds ten rows; no list here needs a "more" row.
const MENU_TOP = ["recent", "expiring", "lapsed", "summary"] as const;
const MENU_LAST = ["newuser", "reminders"] as const;
const GROUPS = {
  customer: ["status", "remind", "ping", "plans", "sessions", "edit", "find", "showpass"],
  subs: ["renew", "renewcheck", "adddays", "refill", "addon"],
  account: ["resetmac", "disconnect", "resetfup", "inactive", "activate"],
} as const;
export type IspGroup = keyof typeof GROUPS;
const MENU_GROUPS = ["customer", "subs", "account"] as const satisfies readonly IspGroup[];
export const ISP_ACTIONS = [...MENU_TOP, ...GROUPS.customer, ...GROUPS.subs, ...GROUPS.account, ...MENU_LAST] as const;
/** What can be started on one named customer from a tap. */
const DO_ACTIONS: ReadonlySet<string> = new Set([...GROUPS.customer, ...GROUPS.subs, ...GROUPS.account].filter((action) => action !== "find"));
/** The customer's own card: the ones used most first, the rest a tap away. */
const CARD_FIRST = ["status", "renew", "remind", "adddays", "resetmac", "edit", "ping", "sessions"] as const;
const CARD_REST = ["renewcheck", "plans", "refill", "addon", "disconnect", "resetfup", "inactive", "activate", "showpass"] as const;
/** A username as PI spells it: what a tap may carry. */
const TAP_USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;
/** The two buttons under the reminders' status. */
const REMINDER_SWITCHES = ["remindon", "remindoff"] as const;
/** "changeservice" is reached from a renewal's "change speed", not from the menu. */
export type IspAction = (typeof ISP_ACTIONS)[number] | "changeservice" | "category" | (typeof REMINDER_SWITCHES)[number];

/** The summary's groups, in the order it counts them. The bridge holds the same list. */
export const ISP_CATEGORIES = ["online", "offline", "active", "expired", "suspended", "cancelled", "expiring"] as const;
export type IspCategory = (typeof ISP_CATEGORIES)[number];
export type IspCounts = Partial<Record<IspCategory, number>>;
export interface IspListed {
  category: IspCategory;
  total: number;
  page: number;
  pages: number;
  customers: { username: string; name?: string; days?: number }[];
}

/** Actions that only read run as soon as the customer is named. Anything not listed here confirms. */
const READ_ONLY: ReadonlySet<IspAction> = new Set<IspAction>(["status", "ping", "renewcheck", "plans", "sessions", "find", "remind"]);

/** Reads about the whole list: there is no customer to ask for. */
const WHOLE_LIST: ReadonlySet<IspAction> = new Set<IspAction>(["summary", "expiring", "lapsed", "recent", "reminders", "remindoff"]);

/** These ask for the exact username: a name can fit someone else. */
const USERNAME_ONLY: ReadonlySet<IspAction> = new Set<IspAction>(["showpass", "edit", "refill", "addon", "adddays", "inactive", "activate", "resetmac", "disconnect", "resetfup", "renew", "renewcheck", "plans", "sessions", "remind"]);

/** Charged for by PI: the price is asked first and shown with the confirm. */
const PRICED: ReadonlySet<IspAction> = new Set<IspAction>(["renew", "resetfup", "changeservice", "adddays", "refill", "addon"]);

/** Bought from a list: the list is shown first, and the pick is priced. */
const PICKED: Partial<Record<IspAction, IspSpeedMode>> = { refill: "f", addon: "a" };

/** The details the desk edits: not money. The bridge holds the same list and checks every value. */
export const ISP_EDIT_FIELDS = ["name", "address", "phone", "email", "note", "password", "region", "nationality", "building"] as const;
export type IspEditField = (typeof ISP_EDIT_FIELDS)[number];
export const ISP_EDIT_LABEL: Record<IspEditField, Record<IspLang, string>> = {
  name: { ar: "الاسم", en: "Name" },
  address: { ar: "العنوان", en: "Address" },
  phone: { ar: "التلفون", en: "Phone" },
  email: { ar: "الإيميل", en: "Email" },
  note: { ar: "الملاحظة", en: "Note" },
  password: { ar: "كلمة السر", en: "Password" },
  region: { ar: "المنطقة", en: "Region" },
  nationality: { ar: "الجنسية", en: "Nationality" },
  building: { ar: "المبنى", en: "Building" },
};
const isEditField = (v: unknown): v is IspEditField => typeof v === "string" && (ISP_EDIT_FIELDS as readonly string[]).includes(v);

/** The day counts offered; any other from 1 to 365 can be typed. */
const DAY_CHOICES = [1, 2, 3, 5, 7, 10, 15, 30] as const;

/** Suspend and activate: who it is, and that it would change something, is asked before the confirm. */
const SWITCHES: ReadonlySet<IspAction> = new Set<IspAction>(["inactive", "activate"]);

/** Their confirm also offers another plan. */
const HAS_SPEEDS: ReadonlySet<IspAction> = new Set<IspAction>(["renew", "changeservice"]);

/** "r": the plan is part of the renewal. "c": a running account changes plan, without renewing. "n": a new account's. "f": extra quota. "a": an add-on. */
export type IspSpeedMode = "r" | "c" | "n" | "f" | "a";
export interface IspSpeeds {
  mode: IspSpeedMode;
  list: { id: number; name: string; price?: string }[];
}

export const ISP_ID_KINDS = ["username", "name"] as const;
export type IspIdKind = (typeof ISP_ID_KINDS)[number];

export type IspStage = "await_value" | "await_confirm";

/** The one step waiting for the owner. */
export interface IspPending {
  action: IspAction;
  kind: IspIdKind | null;
  stage: IspStage | "await_kind";
  value: string | null;
  nonce: string;
  lang: IspLang;
  /** A new account's answers so far. Never its password. */
  extra?: { name?: string; phone?: string; address?: string; service?: number; ready?: boolean; field?: IspEditField } | null;
}

/** The password is asked for last and is never part of the waiting step. */
export const ispAwaitsPassword = (pending: IspPending): boolean =>
  pending.stage === "await_value" &&
  ((pending.action === "newuser" && pending.extra?.service !== undefined) || (pending.action === "edit" && pending.extra?.field === "password"));

/** What to run once the owner has confirmed. */
export interface IspRequest {
  action: IspAction;
  /** Null, with an empty value, for an action about the whole list. */
  kind: IspIdKind | null;
  value: string;
  /** Ask the price only: the confirm comes after the answer. */
  quote?: boolean;
  /** Ask which plans can be chosen, and which page of them to show. */
  speeds?: boolean;
  page?: number;
  /** The plan chosen, or the days to add, on the question that prices it. */
  service?: number;
  days?: number;
  /** A new account, on the question that drafts it. */
  name?: string;
  phone?: string;
  address?: string;
  password?: string;
  /** An edit: which detail, and what it becomes (asked once; the confirm names only the detail). */
  field?: string;
  text?: string;
}

export type IspResult =
  | { ok: true; detail?: string; speeds?: IspSpeeds; customers?: { username: string; name?: string; days?: number }[]; counts?: IspCounts; listed?: IspListed }
  | {
      ok: false;
      reason: "not_connected" | "unsupported" | "not_found" | "failed" | "refused" | "no_speeds" | "already" | "taken" | "stale" | "unsure";
      detail?: string;
    };

/** How long a step waits before it is forgotten, in minutes. */
export const ISP_PENDING_MINUTES = 10;

// ── Words ───────────────────────────────────────────────────────────────────

const ACTION_LABEL: Record<IspAction, Record<IspLang, string>> = {
  summary: { ar: "Summary · الملخص", en: "Subscriber summary" },
  category: { ar: "Group · فئة", en: "Show a group" },
  expiring: { ar: "Expiring · بيخلصوا", en: "Expiring soon" },
  remind: { ar: "Reminder · تذكير", en: "Send a reminder" },
  ping: { ar: "Ping · فحص الاتصال", en: "Ping" },
  resetmac: { ar: "Reset MAC · تصفير الماك", en: "Reset MAC" },
  plans: { ar: "Plans · الباقات", en: "Plans and prices" },
  sessions: { ar: "Sessions · الجلسات", en: "Last sessions" },
  renewcheck: { ar: "Check · فحص التجديد", en: "Renewal check" },
  renew: { ar: "Renew · تجديد", en: "Renew" },
  changeservice: { ar: "Speed · تغيير السرعة", en: "Change speed" },
  refill: { ar: "Refill · تعبئة", en: "Refill quota" },
  addon: { ar: "Add-on · إضافة", en: "Add-on" },
  reminders: { ar: "Reminders · التذكيرات", en: "Customer reminders" },
  remindon: { ar: "Turn on · تشغيل", en: "Turn reminders on" },
  remindoff: { ar: "Turn off · إيقاف", en: "Turn reminders off" },
  disconnect: { ar: "Disconnect · فصل", en: "Disconnect" },
  inactive: { ar: "Suspend · إيقاف", en: "Suspend account" },
  activate: { ar: "Activate · تفعيل", en: "Activate account" },
  adddays: { ar: "Add days · إضافة أيام", en: "Add days" },
  newuser: { ar: "New user · مستخدم جديد", en: "New user" },
  edit: { ar: "Edit · تعديل البيانات", en: "Edit details" },
  resetfup: { ar: "Reset FUP · تصفير FUP", en: "Reset FUP" },
  status: { ar: "Status · حالة الزبون", en: "Customer status" },
  lapsed: { ar: "Lapsed · المنتهين", en: "Lapsed" },
  recent: { ar: "Recent · آخر الزباين", en: "Recent customers" },
  find: { ar: "Find · بحث", en: "Find by name" },
  showpass: { ar: "Password · كلمة السر", en: "Show password" },
};

const ACTION_HINT: Record<IspAction, Record<IspLang, string>> = {
  summary: { ar: "المتصلين والمنتهيين والموقوفين", en: "Online, expired and suspended counts" },
  category: { ar: "زباين فئة وحدة", en: "One group's customers" },
  expiring: { ar: "اليوم وخلال 3 أيام", en: "Today and the next 3 days" },
  remind: { ar: "رسالة جاهزة بتبعتها من رقمك", en: "A ready message you send yourself" },
  ping: { ar: "هل الزبون متصل ويرد", en: "Is the customer reachable" },
  resetmac: { ar: "فك ربط الجهاز الحالي", en: "Unbind the current device" },
  plans: { ar: "السرعات المتاحة للزبون", en: "What this customer can have" },
  sessions: { ar: "آخر 5 مرات اتصل فيها", en: "The last 5 connections" },
  renewcheck: { ar: "قبل ما تجدّد، بدون تجديد", en: "Before renewing; renews nothing" },
  renew: { ar: "بيعرض السعر قبل التأكيد", en: "Shows the price before the confirm" },
  changeservice: { ar: "بيعرض السعر قبل التأكيد", en: "Shows the price before the confirm" },
  refill: { ar: "بيعرض السعر قبل التأكيد", en: "Shows the price before the confirm" },
  addon: { ar: "بيعرض السعر قبل التأكيد", en: "Shows the price before the confirm" },
  reminders: { ar: "رسائل قبل ما يخلص الاشتراك", en: "Messages before an account ends" },
  remindon: { ar: "بدها تأكيد", en: "Asks to confirm" },
  remindoff: { ar: "فورًا", en: "At once" },
  disconnect: { ar: "قطع الجلسة الحالية", en: "Drop the live session" },
  inactive: { ar: "يمنع الزبون من الاتصال", en: "Blocks the customer" },
  activate: { ar: "يرجّع حساب موقوف", en: "Brings a suspended account back" },
  adddays: { ar: "بيعرض السعر قبل التأكيد", en: "Shows the price before the confirm" },
  newuser: { ar: "إنشاء حساب لزبون", en: "Create a customer's account" },
  edit: { ar: "الاسم، العنوان، التلفون، وغيرها", en: "Name, address, phone and more" },
  resetfup: { ar: "بيعرض السعر قبل التأكيد", en: "Shows the price before the confirm" },
  status: { ar: "قراءة فقط", en: "Read only" },
  lapsed: { ar: "خلصوا آخر 90 يوم وما جدّدوا", en: "Expired in the last 90 days" },
  recent: { ar: "اللي اشتغلت عليهم مؤخراً", en: "Those you worked on lately" },
  find: { ar: "جزء من الاسم أو اليوزر", en: "Part of a name, then pick" },
  showpass: { ar: "بتنبعت هون بالشات", en: "Sent here, in this chat" },
};

const KIND_LABEL: Record<IspIdKind, Record<IspLang, string>> = {
  username: { ar: "اسم المستخدم", en: "Username" },
  name: { ar: "الاسم", en: "Name" },
};

const GROUP_LABEL: Record<IspGroup, Record<IspLang, string>> = {
  customer: { ar: "عن زبون", en: "About a customer" },
  subs: { ar: "الاشتراكات", en: "Subscriptions" },
  account: { ar: "إجراءات الحساب", en: "Account actions" },
};
const GROUP_HINT: Record<IspGroup, Record<IspLang, string>> = {
  customer: { ar: "حالة، تذكير، فحص، باقات، تعديل", en: "Status, reminder, ping, plans, edit" },
  subs: { ar: "تجديد، أيام، تعبئة، إضافات", en: "Renew, days, refill, add-ons" },
  account: { ar: "MAC، فصل، تصفير، إيقاف، تفعيل", en: "MAC, disconnect, reset, suspend, activate" },
};

const T = {
  menuHeader: { ar: "مكتب الإنترنت", en: "ISP desk" },
  menuBody: { ar: "اختر العملية، أو اكتب مباشرة: /isp ping ankoun228\n/isp help لكل الأوامر.", en: "Choose an action, or type it: /isp ping ankoun228\n/isp help lists them all." },
  menuButton: { ar: "العمليات", en: "Actions" },
  backToMenu: { ar: "القائمة الرئيسية", en: "Main menu" },
  backToCustomer: { ar: "رجوع للزبون", en: "Back to the customer" },
  otherActions: { ar: "عمليات تانية", en: "Other actions" },
  otherActionsHint: { ar: "باقي ما بيعمل على هالزبون", en: "The rest for this customer" },
  groupBody: { ar: "اختر العملية:", en: "Choose an action:" },
  customerBody: { ar: "شو بدك تعمل للزبون؟", en: "What do you want to do for this customer?" },
  pickCustomer: { ar: "اختار زبون لتجدّد اشتراكه أو لأي عملية تانية.", en: "Pick a customer to renew or to do anything else." },
  customersButton: { ar: "الزباين", en: "Customers" },
  showsPass: { ar: "كلمة السر رح تنبعت هون بالشات.", en: "The password will be sent here, in this chat." },
  whatNext: { ar: "شو بعد؟", en: "What next?" },
  followStatus: { ar: "Status · الحالة", en: "Status" },
  followRenew: { ar: "Renew · تجديد", en: "Renew" },
  followMore: { ar: "عمليات", en: "Actions" },
  followMenu: { ar: "القائمة", en: "Menu" },
  kindBody: { ar: "كيف أحدّد الزبون؟", en: "How do I find the customer?" },
  cancel: { ar: "إلغاء", en: "Cancel" },
  confirm: { ar: "تأكيد", en: "Confirm" },
  reject: { ar: "رفض", en: "Reject" },
  action: { ar: "العملية", en: "Action" },
  by: { ar: "الزبون", en: "Customer" },
  askUsername: { ar: "أرسل اسم المستخدم (account) للزبون.", en: "Send the customer's username (account)." },
  askName: { ar: "أرسل اسم الزبون.", en: "Send the customer's name." },
  badUsername: {
    ar: "اسم المستخدم غير صالح. حروف إنكليزية وأرقام و . _ - @ فقط، حتى 64 حرفًا. أرسله مرة ثانية أو اكتب إلغاء.",
    en: "That username is not valid. Letters, digits and . _ - @ only, up to 64 characters. Send it again, or type cancel.",
  },
  badName: {
    ar: "الاسم غير صالح (من 2 إلى 80 حرفًا). أرسله مرة ثانية أو اكتب إلغاء.",
    en: "That name is not valid (2 to 80 characters). Send it again, or type cancel.",
  },
  replyHint: { ar: "أو اكتب: تأكيد / رفض", en: "Or type: confirm / reject" },
  cancelled: { ar: "تم الإلغاء. لم يتغير شيء.", en: "Cancelled. Nothing was changed." },
  expired: { ar: "انتهت صلاحية هذه الخطوة. اكتب /isp للبدء من جديد.", en: "That step has expired. Type /isp to start again." },
  askEditField: { ar: "شو بدك تعدّل؟", en: "What do you want to edit?" },
  editFieldsButton: { ar: "اختار", en: "Choose" },
  editSaves: { ar: "إذا أكّدت، بينحفظ بـ PI.", en: "Confirming saves it in PI." },
  badEditValue: { ar: "اكتب القيمة الجديدة (حتى 254 حرف).", en: "Type the new value (up to 254 characters)." },
  nothingWaiting: { ar: "لا توجد عملية بانتظارك. اكتب /isp.", en: "Nothing is waiting. Type /isp." },
  notConnected: {
    ar: "خدمة الإنترنت غير موصولة بعد، فلم أنفّذ شيئًا.",
    en: "The ISP service is not connected yet, so nothing was run.",
  },
  unsupported: {
    ar: "هذه العملية غير مفعّلة بعد في الخدمة، فلم أنفّذ شيئًا.",
    en: "That action is not enabled in the service yet, so nothing was run.",
  },
  notFound: {
    ar: "ما لقيت مشتركًا عندك باسم المستخدم هذا، فلم أنفّذ شيئًا.",
    en: "No subscriber of yours has that username, so nothing was run.",
  },
  failed: { ar: "فشل التنفيذ. لم أتأكد أن شيئًا تغيّر.", en: "It failed. I cannot confirm anything changed." },
  charges: { ar: "إذا أكّدت، بينسحب من رصيدك.", en: "Confirming charges your balance." },
  priceAbove: { ar: "السعر بالرسالة اللي قبل.", en: "The price is in the message above." },
  refused: { ar: "PI رفض الطلب، فما نفّذت شي.", en: "PI refused, so nothing was done." },
  changeSpeed: { ar: "تغيير السرعة", en: "Change speed" },
  changesNow: {
    ar: "هيدا تغيير سرعة فورًا، مش تجديد. PI بيحسب فرق الأيام الباقية، وإذا نزّلت السرعة بيرجع الفرق إلك مش للزبون.",
    en: "This changes the speed now; it is not a renewal. PI prices the remaining days, and a downgrade refunds you, not the customer.",
  },
  speedsRenew: { ar: "اختر السرعة للتجديد:", en: "Choose the speed to renew on:" },
  speedsChange: {
    ar: "اشتراكه بعده شغّال، فاختيار السرعة بيغيّرها بدون تجديد. اختر:",
    en: "This account is still running, so a new speed changes it without renewing. Choose:",
  },
  speedsButton: { ar: "السرعات", en: "Speeds" },
  pickRefill: { ar: "اختر كمية التعبئة:", en: "Choose the extra quota:" },
  refillButton: { ar: "الكميات", en: "Quotas" },
  otherRefill: { ar: "تغيير الكمية", en: "Other quota" },
  noRefills: { ar: "PI ما عرض ولا كمية تعبئة لهالزبون، فما نفّذت شي.", en: "PI offers no quota for this customer, so nothing was done." },
  pickAddon: { ar: "اختر الإضافة:", en: "Choose the add-on:" },
  addonButton: { ar: "الإضافات", en: "Add-ons" },
  otherAddon: { ar: "إضافة تانية", en: "Other add-on" },
  noAddons: { ar: "PI ما عرض ولا إضافة لهالزبون، فما نفّذت شي.", en: "PI offers no add-on for this customer, so nothing was done." },
  morePicks: { ar: "المزيد", en: "More" },
  itemPrice: { ar: "السعر", en: "Price" },
  reminds: {
    ar: "بعد التأكيد، بينبعت للزباين أوتوماتيك من رقم Visionex: قبل ٣ أيام، وقبل يوم، ولما يخلص، وبعد التجديد. الرسائل:",
    en: "Once confirmed, customers are messaged automatically from the Visionex number: 3 days before, 1 day before, at the end, and on renewal. The messages:",
  },
  askPayNumber: { ar: "أرسل رقم Whish اللي بدك ينكتب بالرسائل.", en: "Send the Whish number to write in the messages." },
  badPayNumber: { ar: "الرقم غير صالح (من 7 إلى 15 رقم). أرسله مرة ثانية.", en: "That number is not valid (7 to 15 digits). Send it again." },
  moreSpeeds: { ar: "سرعات أكتر", en: "More speeds" },
  speedPrice: { ar: "سعر الباقة", en: "Plan price" },
  suspends: { ar: "إذا أكّدت، بينقطع الإنترنت عنه وبيضل موقوف لحتى تفعّله.", en: "Confirming cuts the customer off until you activate the account." },
  activates: { ar: "إذا أكّدت، بيرجع فيه يتصل.", en: "Confirming lets the customer connect again." },
  alreadyOff: { ar: "الحساب موقوف من قبل، فما نفّذت شي.", en: "The account is already suspended, so nothing was done." },
  alreadyOn: { ar: "الحساب مش موقوف، فما نفّذت شي.", en: "The account is not suspended, so nothing was done." },
  howManyDays: { ar: "كم يوم بدك تضيف؟ اختار من اللائحة أو اكتب الرقم.", en: "How many days? Choose from the list or type the number." },
  daysButton: { ar: "عدد الأيام", en: "Days" },
  otherDays: { ar: "تغيير الأيام", en: "Other days" },
  askNewUsername: {
    ar: "أرسل اسم المستخدم الجديد (account): حروف إنكليزية وأرقام و . _ - @ ، من 3 أحرف وطالع.",
    en: "Send the new username (account): letters, digits and . _ - @, at least 3 characters.",
  },
  askNewName: { ar: "أرسل اسم الزبون.", en: "Send the customer's name." },
  askPhone: { ar: "أرسل رقم تلفون الزبون، أو اكتب - لتتخطّى.", en: "Send the customer's phone number, or type - to skip." },
  badPhone: {
    ar: "رقم التلفون غير صالح (من 6 إلى 20 رقمًا). أرسله مرة ثانية، أو - لتتخطّى.",
    en: "That phone number is not valid (6 to 20 digits). Send it again, or - to skip.",
  },
  askAddress: { ar: "أرسل عنوان الزبون، أو اكتب - لتتخطّى.", en: "Send the customer's address, or type - to skip." },
  badAddress: { ar: "العنوان طويل أو غير صالح (حتى 80 حرفًا). أرسله مرة ثانية، أو - لتتخطّى.", en: "That address is not valid (up to 80 characters). Send it again, or - to skip." },
  askPassword: {
    ar: "أرسل كلمة السر: من 4 إلى 32، حروف إنكليزية وأرقام ورموز، بلا فراغ، وما تبدأ بـ / . أو اكتب إلغاء.",
    en: "Send the password: 4 to 32 English letters, digits or symbols, no spaces, not starting with /. Or type cancel.",
  },
  badPassword: {
    ar: "كلمة السر غير صالحة: من 4 إلى 32، بلا فراغ ولا حروف عربية. أرسلها مرة ثانية أو اكتب إلغاء.",
    en: "That password is not valid: 4 to 32, no spaces. Send it again, or type cancel.",
  },
  creates: {
    ar: "إذا أكّدت، بينعمل الحساب، وبينسحب سعر الباقة من رصيدك إذا PI بيحسبه.",
    en: "Confirming creates the account, and PI may charge the plan's price to your balance.",
  },
  speedsNew: { ar: "اختر سرعة الزبون الجديد:", en: "Choose the new customer's speed:" },
  taken: { ar: "اسم المستخدم هذا مستعمل، فما نفّذت شي. ابدأ من /isp.", en: "That username is taken, so nothing was done. Start from /isp." },
  noNewSpeeds: { ar: "ما قدرت جيب لائحة السرعات من PI، فما نفّذت شي.", en: "I could not get the list of speeds from PI, so nothing was done." },
  noSpeeds: { ar: "PI ما عرض سرعات تانية لهالزبون.", en: "PI offers this account no other speed." },
  stale: {
    ar: "السعر تغيّر أو مرق عليه أكتر من 10 دقايق، فما نفّذت شي. ابدأ من /isp.",
    en: "The price changed or is more than 10 minutes old, so nothing was done. Start from /isp.",
  },
  unsure: {
    ar: "ما قدرت أتأكد إذا تنفّذ أو انسحب شي. افحص بـ PI قبل ما تعيد.",
    en: "I could not tell whether it went through. Check PI before trying again.",
  },
} as const;

const t = (entry: Record<IspLang, string>, lang: IspLang): string => entry[lang];

// ── Ids ─────────────────────────────────────────────────────────────────────

const ID_PREFIX = "isp:";

export const ispActionId = (action: IspAction, lang: IspLang): string => `${ID_PREFIX}a:${action}:${lang}`;
export const ispKindId = (kind: IspIdKind): string => `${ID_PREFIX}k:${kind}`;
export const ispConfirmId = (nonce: string): string => `${ID_PREFIX}y:${nonce}`;
export const ispRejectId = (nonce: string): string => `${ID_PREFIX}n:${nonce}`;
export const ispSpeedsId = (nonce: string, page = 0): string => `${ID_PREFIX}v:${nonce}:${page}`;
export const ispSpeedId = (nonce: string, mode: IspSpeedMode, service: number): string => `${ID_PREFIX}s:${nonce}:${mode}:${service}`;
export const ispDaysId = (nonce: string, days: number): string => `${ID_PREFIX}d:${nonce}:${days}`;
export const ispDayListId = (nonce: string): string => `${ID_PREFIX}w:${nonce}`;
export const ispFieldId = (nonce: string, field: IspEditField): string => `${ID_PREFIX}f:${nonce}:${field}`;
export const ispGroupId = (group: IspGroup, lang: IspLang): string => `${ID_PREFIX}g:${group}:${lang}`;
export const ispMenuId = (lang: IspLang): string => `${ID_PREFIX}m:${lang}`;
export const ispCustomerId = (username: string, lang: IspLang): string => `${ID_PREFIX}u:${lang}:${username}`;
export const ispOthersId = (username: string, lang: IspLang): string => `${ID_PREFIX}o:${lang}:${username}`;
export const ispDoId = (action: IspAction, lang: IspLang, username: string): string => `${ID_PREFIX}c:${action}:${lang}:${username}`;
export const ispCategoriesId = (lang: IspLang): string => `${ID_PREFIX}ls:${lang}`;
export const ispCategoryId = (category: IspCategory, lang: IspLang, page = 1): string => `${ID_PREFIX}l:${category}:${lang}:${page}`;
export const ISP_CANCEL_ID = `${ID_PREFIX}x`;

export type IspTap =
  | { type: "action"; action: IspAction; lang: IspLang }
  | { type: "more"; lang: IspLang }
  | { type: "menu"; lang: IspLang }
  | { type: "categories"; lang: IspLang }
  | { type: "category"; category: IspCategory; page: number; lang: IspLang }
  | { type: "group"; group: IspGroup; lang: IspLang }
  | { type: "customer"; username: string; lang: IspLang; others: boolean }
  | { type: "do"; action: IspAction; username: string; lang: IspLang; days?: number }
  | { type: "newuser"; username: string; lang: IspLang }
  | { type: "kind"; kind: IspIdKind }
  | { type: "confirm"; nonce: string }
  | { type: "reject"; nonce: string }
  | { type: "speeds"; nonce: string; page: number }
  | { type: "speed"; nonce: string; mode: IspSpeedMode; service: number }
  | { type: "days"; nonce: string; days: number }
  | { type: "daylist"; nonce: string }
  | { type: "field"; nonce: string; field: IspEditField }
  | { type: "cancel" };

/** What a tapped id is, or null when it is not one of this desk's. */
export function parseIspTap(id: string | null | undefined): IspTap | null {
  const value = id ?? "";
  if (!value.startsWith(ID_PREFIX)) return null;
  if (value === ISP_CANCEL_ID) return { type: "cancel" };
  const action = /^isp:a:([a-z]+):(ar|en)$/.exec(value);
  if (action && ([...ISP_ACTIONS, ...REMINDER_SWITCHES] as readonly string[]).includes(action[1])) {
    return { type: "action", action: action[1] as IspAction, lang: action[2] as IspLang };
  }
  const more = /^isp:more:(ar|en)$/.exec(value);
  if (more) return { type: "more", lang: more[1] as IspLang };
  const menu = /^isp:m:(ar|en)$/.exec(value);
  if (menu) return { type: "menu", lang: menu[1] as IspLang };
  const group = /^isp:g:([a-z]+):(ar|en)$/.exec(value);
  if (group && (MENU_GROUPS as readonly string[]).includes(group[1])) return { type: "group", group: group[1] as IspGroup, lang: group[2] as IspLang };
  const customer = /^isp:([uo]):(ar|en):([^:]+)$/.exec(value);
  if (customer && TAP_USERNAME.test(customer[3])) return { type: "customer", username: customer[3], lang: customer[2] as IspLang, others: customer[1] === "o" };
  const doing = /^isp:c:([a-z]+):(ar|en):([^:]+)$/.exec(value);
  if (doing && DO_ACTIONS.has(doing[1]) && TAP_USERNAME.test(doing[3])) {
    return { type: "do", action: doing[1] as IspAction, username: doing[3], lang: doing[2] as IspLang };
  }
  const groups = /^isp:ls:(ar|en)$/.exec(value);
  if (groups) return { type: "categories", lang: groups[1] as IspLang };
  const listing = /^isp:l:([a-z]+):(ar|en):([1-9]\d{0,3})$/.exec(value);
  if (listing && (ISP_CATEGORIES as readonly string[]).includes(listing[1])) {
    return { type: "category", category: listing[1] as IspCategory, lang: listing[2] as IspLang, page: Number(listing[3]) };
  }
  const kind = /^isp:k:([a-z]+)$/.exec(value);
  if (kind && (ISP_ID_KINDS as readonly string[]).includes(kind[1])) {
    return { type: "kind", kind: kind[1] as IspIdKind };
  }
  const yes = /^isp:y:([A-Za-z0-9]{6,32})$/.exec(value);
  if (yes) return { type: "confirm", nonce: yes[1] };
  const no = /^isp:n:([A-Za-z0-9]{6,32})$/.exec(value);
  if (no) return { type: "reject", nonce: no[1] };
  const list = /^isp:v:([A-Za-z0-9]{6,32}):(\d)$/.exec(value);
  if (list) return { type: "speeds", nonce: list[1], page: Number(list[2]) };
  const one = /^isp:s:([A-Za-z0-9]{6,32}):([rcnfa]):([1-9]\d{0,8})$/.exec(value);
  if (one) return { type: "speed", nonce: one[1], mode: one[2] as IspSpeedMode, service: Number(one[3]) };
  const days = /^isp:d:([A-Za-z0-9]{6,32}):([1-9]\d{0,2})$/.exec(value);
  if (days && Number(days[2]) <= 365) return { type: "days", nonce: days[1], days: Number(days[2]) };
  const dayList = /^isp:w:([A-Za-z0-9]{6,32})$/.exec(value);
  if (dayList) return { type: "daylist", nonce: dayList[1] };
  const detail = /^isp:f:([A-Za-z0-9]{6,32}):([a-z]{2,12})$/.exec(value);
  if (detail && isEditField(detail[2])) return { type: "field", nonce: detail[1], field: detail[2] };
  return null;
}

// ── Typed commands ──────────────────────────────────────────────────────────

/** `/isp`, `/isp en`, `/isp ar` — the language is the owner's choice, Arabic by default. */
export function parseIspCommand(text: string | null | undefined): { lang: IspLang } | null {
  const match = /^\/isp(?:\s+(ar|en))?\s*$/i.exec((text ?? "").trim());
  if (!match) return null;
  return { lang: (match[1]?.toLowerCase() as IspLang | undefined) ?? "ar" };
}

const CONFIRM_WORDS = /^(confirm|yes|ok|تأكيد|تاكيد|أكد|اكد|نعم)$/i;
const REJECT_WORDS = /^(reject|no|رفض|ارفض|لا)$/i;
const CANCEL_WORDS = /^(cancel|stop|#|الغاء|إلغاء|الغي|ألغِ)$/i;

export type IspTypedAnswer = "confirm" | "reject" | "cancel" | null;

export function parseIspAnswer(text: string | null | undefined): IspTypedAnswer {
  const value = (text ?? "").trim().replace(/^[\s.!؟?،]+|[\s.!؟?،]+$/g, "");
  if (!value || value.length > 12) return null;
  if (CONFIRM_WORDS.test(value)) return "confirm";
  if (REJECT_WORDS.test(value)) return "reject";
  if (CANCEL_WORDS.test(value)) return "cancel";
  return null;
}

// ── What the owner types as the identifier ──────────────────────────────────

const USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;

/** The identifier, cleaned, or null when it is not acceptable for that kind. */
export function cleanIdentifier(kind: IspIdKind, raw: string | null | undefined): string | null {
  const text = (raw ?? "").normalize("NFC").trim();
  if (kind === "username") return USERNAME.test(text) ? text : null;
  // A name: ordinary letters, spaces and common marks; no control or invisible
  // characters, and short enough to read back in a confirm.
  const spaced = text.replace(/\s+/g, " ");
  const length = [...spaced].length;
  if (length < 2 || length > 80) return null;
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(spaced)) return null;
  return spaced;
}

// ── Messages ────────────────────────────────────────────────────────────────

const clip = (text: string, limit: number): string =>
  [...text].length <= limit ? text : `${[...text].slice(0, limit - 1).join("").trimEnd()}…`;

type Row = { id: string; title: string; description?: string };
const actionRow = (action: IspAction, lang: IspLang): Row => ({
  id: ispActionId(action, lang),
  title: clip(t(ACTION_LABEL[action], lang), 24),
  description: clip(t(ACTION_HINT[action], lang), 72),
});
const menuRow = (lang: IspLang): Row => ({ id: ispMenuId(lang), title: t(T.backToMenu, lang) });

/** `only`: the staff desk's own short list, with no groups. */
export function ispMenuMessage(lang: IspLang, only?: readonly IspAction[]): Tappable {
  const rows: Row[] = only
    ? only.map((action) => actionRow(action, lang))
    : [
        ...MENU_TOP.map((action) => actionRow(action, lang)),
        ...MENU_GROUPS.map((group) => ({ id: ispGroupId(group, lang), title: t(GROUP_LABEL[group], lang), description: clip(t(GROUP_HINT[group], lang), 72) })),
        ...MENU_LAST.map((action) => actionRow(action, lang)),
      ];
  const text = [
    `*${t(T.menuHeader, lang)}*`,
    t(T.menuBody, lang),
    ...rows.map((row, i) => `${i + 1}. ${row.title}`),
  ].join("\n");
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: t(T.menuHeader, lang) },
      body: { text: t(T.menuBody, lang) },
      action: { button: t(T.menuButton, lang), sections: [{ title: t(T.menuHeader, lang), rows }] },
    },
    text,
  };
}

/** The last customers the owner worked on, newest first, five at most, each once. */
export const ISP_RECENT_MAX = 5;
export function ispRecentNext(list: readonly string[], username: string): string[] {
  if (!TAP_USERNAME.test(username)) return [...list].slice(0, ISP_RECENT_MAX);
  return [username, ...list.filter((u) => u.toLowerCase() !== username.toLowerCase())].slice(0, ISP_RECENT_MAX);
}
export function ispRecentResult(list: readonly string[], lang: IspLang): IspResult {
  const ar = lang === "ar";
  const usable = list.filter((u) => TAP_USERNAME.test(u));
  if (!usable.length) return { ok: true, detail: ar ? "لسا ما اشتغلت على أي زبون من هون." : "You have not worked on a customer here yet." };
  return { ok: true, detail: [ar ? "آخر الزباين:" : "Recent customers:", ...usable].join("\n"), customers: usable.map((username) => ({ username })) };
}

/** One group's actions, with the way back. */
export function ispGroupMessage(group: IspGroup, lang: IspLang): Tappable {
  const rows: Row[] = [...GROUPS[group].map((action) => actionRow(action, lang)), menuRow(lang)];
  const title = t(GROUP_LABEL[group], lang);
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: title },
      body: { text: t(T.groupBody, lang) },
      action: { button: t(T.menuButton, lang), sections: [{ title, rows }] },
    },
    text: [`*${title}*`, t(T.groupBody, lang), ...rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

/**
 * What can be done for one customer, from a tap on their name. `only` is the staff's own short list:
 * the same card with nothing but what they may do, and no "other actions".
 */
export function ispCustomerMessage(username: string, lang: IspLang, only?: readonly IspAction[], others = false): Tappable {
  const pick = <A extends IspAction>(list: readonly A[]): A[] => list.filter((action) => !only || only.includes(action));
  const rows: Row[] = pick(others ? CARD_REST : CARD_FIRST).map((action) => ({ ...actionRow(action, lang), id: ispDoId(action, lang, username) }));
  if (!only) {
    rows.push(others ? { id: ispCustomerId(username, lang), title: t(T.backToCustomer, lang) } : { id: ispOthersId(username, lang), title: t(T.otherActions, lang), description: t(T.otherActionsHint, lang) });
  }
  if (!others || only) rows.push(menuRow(lang));
  const body = `${t(T.customerBody, lang)}\n${username}`;
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: clip(username, 60) },
      body: { text: body },
      action: { button: t(T.menuButton, lang), sections: [{ title: clip(username, 24), rows }] },
    },
    text: [body, ...rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

/** When, from today: ahead for those who end, behind for those who ended. */
export function ispDayLabel(days: number, lang: IspLang): string {
  const ar = lang === "ar";
  if (days >= 0) return EXPIRY_DAY[lang][days] ?? (ar ? `بعد ${days} ${days > 10 ? "يوم" : "أيام"}` : `In ${days} days`);
  if (days === -1) return ar ? "من أمس" : "Yesterday";
  return ar ? `من ${-days} يوم` : `${-days} days ago`;
}

const EXPIRY_DAY: Record<IspLang, string[]> = {
  ar: ["اليوم", "بكرا", "بعد يومين", "بعد 3 أيام"],
  en: ["Today", "Tomorrow", "In 2 days", "In 3 days"],
};

const CATEGORY_LABEL: Record<IspCategory, Record<IspLang, string>> = {
  online: { ar: "Online · متصلين", en: "Online now" },
  offline: { ar: "Offline · مش متصلين", en: "Offline" },
  active: { ar: "Active · شغّالين", en: "Active" },
  expired: { ar: "Expired · منتهيين", en: "Expired" },
  suspended: { ar: "Suspended · موقوفين", en: "Suspended" },
  cancelled: { ar: "Cancelled · ملغيين", en: "Cancelled" },
  expiring: { ar: "Expiring · بيخلصوا", en: "Expiring soon" },
};

/** The summary's groups to open. A group counted as empty is left out. */
export function ispCategoriesMessage(counts: IspCounts, lang: IspLang): Tappable {
  const ar = lang === "ar";
  const rows: Row[] = [
    ...ISP_CATEGORIES.filter((category) => counts[category] !== 0).map((category) => ({
      id: ispCategoryId(category, lang),
      title: t(CATEGORY_LABEL[category], lang),
      ...(counts[category] === undefined ? {} : { description: `${ar ? "العدد" : "Count"}: ${counts[category]}` }),
    })),
    menuRow(lang),
  ];
  const title = ar ? "المشتركين حسب الفئة" : "Subscribers by group";
  const body = ar ? "اختار فئة لتشوف زباينها وتشتغل عليهم." : "Pick a group to see and handle its customers.";
  const button = ar ? "الفئات" : "Groups";
  return {
    interactive: { type: "list", header: { type: "text", text: title }, body: { text: body }, action: { button, sections: [{ title: button, rows }] } },
    text: [body, ...rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

/** One page of a group: tap a customer for their card, or move through the pages. */
export function ispCategoryMessage(listed: IspListed, lang: IspLang): Tappable {
  const ar = lang === "ar";
  const { category, total, page, pages } = listed;
  const label = t(CATEGORY_LABEL[category], lang);
  const when = (days?: number) => {
    if (days === undefined) return "";
    if (days >= 0) return ar ? `بيخلص ${ispDayLabel(days, lang)}` : `Ends ${ispDayLabel(days, lang).toLowerCase()}`;
    return ar ? `خلص ${ispDayLabel(days, lang)}` : `Ended ${ispDayLabel(days, lang).toLowerCase()}`;
  };
  const rows: Row[] = listed.customers
    .filter((c) => TAP_USERNAME.test(c.username))
    .slice(0, 7)
    .map((c) => ({ id: ispCustomerId(c.username, lang), title: clip(c.username, 24), description: clip([when(c.days), c.name ?? ""].filter(Boolean).join(" · "), 72) }));
  if (page < pages) rows.push({ id: ispCategoryId(category, lang, page + 1), title: ar ? "الصفحة التالية" : "Next page" });
  if (page > 1) rows.push({ id: ispCategoryId(category, lang, page - 1), title: ar ? "الصفحة السابقة" : "Previous page" });
  rows.push({ id: ispCategoriesId(lang), title: ar ? "فئة تانية" : "Another group" });
  const body = !total
    ? `${label}: ${ar ? "ما في حدا." : "nobody."}`
    : `${label}: ${total}${pages > 1 ? (ar ? `، صفحة ${page} من ${pages}` : `, page ${page} of ${pages}`) : ""}`;
  const button = t(T.customersButton, lang);
  return {
    interactive: { type: "list", header: { type: "text", text: label }, body: { text: body }, action: { button, sections: [{ title: button, rows }] } },
    text: [body, ...rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

/** Those who expire soon, to tap one: ten rows at most; the text above has the rest. */
export function ispExpiringPicker(list: readonly { username: string; name?: string; days?: number }[], lang: IspLang): Tappable | null {
  const rows: Row[] = list
    .filter((c) => TAP_USERNAME.test(c.username))
    .slice(0, 10)
    .map((c) => ({
      id: ispCustomerId(c.username, lang),
      title: clip(c.username, 24),
      description: clip([c.days === undefined ? "" : ispDayLabel(c.days, lang), c.name ?? ""].filter(Boolean).join(" · "), 72),
    }));
  if (!rows.length) return null;
  const body = t(T.pickCustomer, lang);
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: t(T.customersButton, lang) },
      body: { text: body },
      action: { button: t(T.customersButton, lang), sections: [{ title: t(T.customersButton, lang), rows }] },
    },
    text: [body, ...rows.map((row, i) => `${i + 1}. ${row.title}`)].join("\n"),
  };
}

/**
 * The buttons under a finished step, for the customer it was about: the next thing, the customer's
 * other actions, the menu. Only for one exact username. The text is the button message's body when it fits.
 */
export function ispFollowUp(request: IspRequest, text: string, lang: IspLang, staff = false): { message: Tappable; inline: boolean } | null {
  if (request.kind !== "username" || request.quote || !TAP_USERNAME.test(request.value) || !DO_ACTIONS.has(request.action)) return null;
  const quick = staff ? (request.action === "status" ? null : "status") : request.action === "renew" ? "status" : "renew";
  const buttons = [
    ...(quick ? [{ id: ispDoId(quick, lang, request.value), title: t(quick === "status" ? T.followStatus : T.followRenew, lang) }] : []),
    { id: ispCustomerId(request.value, lang), title: t(T.followMore, lang) },
    { id: ispMenuId(lang), title: t(T.followMenu, lang) },
  ];
  const inline = [...text].length <= 1000;
  const body = inline ? text : t(T.whatNext, lang);
  return {
    inline,
    message: {
      interactive: {
        type: "button",
        body: { text: body },
        action: { buttons: buttons.map((b) => ({ type: "reply" as const, reply: b })) },
      },
      text: body,
    },
  };
}

export function ispKindMessage(action: IspAction, lang: IspLang): Tappable {
  const body = `*${t(ACTION_LABEL[action], lang)}*\n${t(T.kindBody, lang)}`;
  return {
    interactive: {
      type: "button",
      body: { text: body },
      action: {
        buttons: [
          { type: "reply", reply: { id: ispKindId("username"), title: t(KIND_LABEL.username, lang) } },
          { type: "reply", reply: { id: ispKindId("name"), title: t(KIND_LABEL.name, lang) } },
          { type: "reply", reply: { id: ISP_CANCEL_ID, title: t(T.cancel, lang) } },
        ],
      },
    },
    text: `${body}\n1. ${t(KIND_LABEL.username, lang)}\n2. ${t(KIND_LABEL.name, lang)}`,
  };
}

export function ispAskValue(kind: IspIdKind, lang: IspLang): string {
  return t(kind === "username" ? T.askUsername : T.askName, lang);
}

/** A typed day count, in either set of digits, from 1 to 365. */
function typedDays(text: string): number | null {
  const ascii = text.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  const n = /^\d{1,3}$/.test(ascii) ? Number(ascii) : 0;
  return n >= 1 && n <= 365 ? n : null;
}

const daysWord = (n: number, lang: IspLang): string => {
  if (lang === "en") return n === 1 ? "1 day" : `${n} days`;
  return n === 1 ? "يوم واحد" : n === 2 ? "يومين" : n <= 10 ? `${n} أيام` : `${n} يوم`;
};

export function ispDaysMessage(pending: IspPending): Tappable {
  const { lang, nonce } = pending;
  const rows = DAY_CHOICES.map((n) => ({ id: ispDaysId(nonce, n), title: daysWord(n, lang) }));
  rows.push({ id: ispRejectId(nonce), title: t(T.cancel, lang) });
  const body = t(T.howManyDays, lang);
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: t(ACTION_LABEL.adddays, lang) },
      body: { text: body },
      action: { button: t(T.daysButton, lang), sections: [{ title: t(T.daysButton, lang), rows }] },
    },
    text: body,
  };
}

export function ispConfirmMessage(pending: IspPending, quoted?: string): Tappable {
  const { lang } = pending;
  const kind = pending.kind ?? "username";
  const lines = [`*${t(T.action, lang)}:* ${t(ACTION_LABEL[pending.action], lang)}`];
  // A quote names the customer itself, as PI spells it: what was typed would only repeat it.
  // Turning reminders on is about everyone: the confirm shows what they will get.
  const everyone = pending.action === "remindon";
  if (!quoted && !everyone) lines.push(`*${t(T.by, lang)}* (${t(KIND_LABEL[kind], lang)}): ${pending.value ?? ""}`);
  if (everyone) {
    const pay = pending.value ?? "";
    lines.push(t(T.reminds, lang), ispReminderPreview("ending", pay), "—", ispReminderPreview("ended", pay), "—", ispReminderPreview("renewed", pay));
  }
  if (PRICED.has(pending.action)) {
    lines.push(quoted ?? t(T.priceAbove, lang), t(pending.action === "changeservice" ? T.changesNow : T.charges, lang));
  } else if (SWITCHES.has(pending.action)) {
    if (quoted) lines.push(quoted);
    lines.push(t(pending.action === "inactive" ? T.suspends : T.activates, lang));
  } else if (pending.action === "newuser") {
    if (quoted) lines.push(quoted);
    lines.push(t(T.creates, lang));
  } else if (pending.action === "edit") {
    if (quoted) lines.push(quoted);
    lines.push(t(T.editSaves, lang));
  } else if (pending.action === "showpass") {
    lines.push(t(T.showsPass, lang));
  }
  const body = clip(lines.join("\n"), 1024);
  const speeds = HAS_SPEEDS.has(pending.action);
  // The middle button: another speed, or another number of days.
  const other = speeds
    ? { id: ispSpeedsId(pending.nonce), title: t(T.changeSpeed, lang) }
    : pending.action === "adddays"
      ? { id: ispDayListId(pending.nonce), title: t(T.otherDays, lang) }
      : PICKED[pending.action]
        ? { id: ispSpeedsId(pending.nonce), title: t(pending.action === "refill" ? T.otherRefill : T.otherAddon, lang) }
        : null;
  return {
    interactive: {
      type: "button",
      body: { text: body },
      action: {
        buttons: [
          { type: "reply", reply: { id: ispConfirmId(pending.nonce), title: t(T.confirm, lang) } },
          ...(other ? [{ type: "reply" as const, reply: other }] : []),
          { type: "reply", reply: { id: ispRejectId(pending.nonce), title: t(other || pending.action === "newuser" || pending.action === "edit" ? T.cancel : T.reject, lang) } },
        ],
      },
    },
    text: `${body}\n\n${t(T.replyHint, lang)}`,
  };
}

/** Which detail to edit: nine details and cancel. */
export function ispEditFieldsMessage(pending: IspPending): Tappable {
  const { lang, nonce } = pending;
  const rows = [
    ...ISP_EDIT_FIELDS.map((field) => ({ id: ispFieldId(nonce, field), title: clip(t(ISP_EDIT_LABEL[field], lang), 24) })),
    { id: ispRejectId(nonce), title: t(T.cancel, lang) },
  ];
  const body = `${t(T.askEditField, lang)}\n${pending.value ?? ""}`;
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: t(ACTION_LABEL.edit, lang) },
      body: { text: clip(body, 1024) },
      action: { button: t(T.editFieldsButton, lang), sections: [{ title: t(ACTION_LABEL.edit, lang), rows }] },
    },
    text: [body, ...rows.map((row) => row.title)].join("\n"),
  };
}

/** What to type for the chosen detail. */
const askEditValue = (field: IspEditField, lang: IspLang): string => {
  const label = t(ISP_EDIT_LABEL[field], lang);
  if (field === "password") return lang === "ar" ? `اكتب ${label} الجديدة (4 إلى 32 حرف بلا فراغ). ما رح تنعرض ولا تنحفظ بسجل.` : `Type the new ${label.toLowerCase()} (4 to 32 characters, no spaces). It is not shown or logged.`;
  return lang === "ar" ? `اكتب ${label} الجديد. اكتب - لتفضّيه.` : `Type the new ${label.toLowerCase()}. Type - to clear it.`;
};

/** The plans to choose from. Ten rows at most: eight plans, "more" when there are others, and cancel. */
export function ispSpeedsMessage(pending: IspPending, speeds: IspSpeeds, page = 0): Tappable {
  const { lang, nonce } = pending;
  const pages = Math.max(1, Math.ceil(speeds.list.length / 8));
  const shown = speeds.list.slice((page % pages) * 8, (page % pages) * 8 + 8);
  const picked = speeds.mode === "f" || speeds.mode === "a";
  const rows: { id: string; title: string; description?: string }[] = shown.map((p) => {
    const price = p.price ? `${t(picked ? T.itemPrice : T.speedPrice, lang)}: ${p.price}` : "";
    // A name too long for the title is said whole underneath.
    const description = clip([[...p.name].length > 24 ? p.name : "", price].filter(Boolean).join(" · "), 72);
    return { id: ispSpeedId(nonce, speeds.mode, p.id), title: clip(p.name, 24), ...(description ? { description } : {}) };
  });
  if (pages > 1) rows.push({ id: ispSpeedsId(nonce, ((page % pages) + 1) % pages), title: t(picked ? T.morePicks : T.moreSpeeds, lang) });
  rows.push({ id: ispRejectId(nonce), title: t(T.cancel, lang) });
  const body = t({ r: T.speedsRenew, c: T.speedsChange, n: T.speedsNew, f: T.pickRefill, a: T.pickAddon }[speeds.mode], lang);
  const header = { r: T.changeSpeed, c: T.changeSpeed, n: ACTION_LABEL.newuser, f: ACTION_LABEL.refill, a: ACTION_LABEL.addon }[speeds.mode];
  const button = t(speeds.mode === "f" ? T.refillButton : speeds.mode === "a" ? T.addonButton : T.speedsButton, lang);
  return {
    interactive: {
      type: "list",
      header: { type: "text", text: t(header, lang) },
      body: { text: body },
      action: { button, sections: [{ title: button, rows }] },
    },
    text: [body, ...rows.map((row) => row.title)].join("\n"),
  };
}

/** The reminders' status, with the one button that changes it. */
export function ispReminderMessage(detail: string, enabled: boolean, lang: IspLang): Tappable {
  const action: IspAction = enabled ? "remindoff" : "remindon";
  const body = clip(detail, 1024);
  const title = t(ACTION_LABEL[action], lang);
  return {
    interactive: {
      type: "button",
      body: { text: body },
      action: { buttons: [{ type: "reply", reply: { id: `${ID_PREFIX}a:${action}:${lang}`, title } }] },
    },
    text: body,
  };
}

/** An action's name as the desk shows it. */
export const ispActionLabel = (action: IspAction, lang: IspLang): string => t(ACTION_LABEL[action], lang);

/** The sentence that closes a confirmed step. */
export function ispResultText(request: IspRequest, result: IspResult, lang: IspLang): string {
  // Narrowed with `in`, not on `ok`: the repo's compiler is not in strict mode,
  // where a boolean-literal discriminant does not narrow.
  if (!("reason" in result)) {
    // The name of what was asked as a title, then the answer: no "done" before it.
    const head = `*${t(ACTION_LABEL[request.action], lang)}*`;
    // WhatsApp takes 4096; a list of who expires needs most of it.
    return result.detail ? `${head}\n${clip(result.detail, 3500)}` : head;
  }
  if (result.reason === "not_connected") return t(T.notConnected, lang);
  if (result.reason === "unsupported") return t(T.unsupported, lang);
  if (result.reason === "not_found") return t(T.notFound, lang);
  if (result.reason === "no_speeds" && request.action === "newuser") return t(T.noNewSpeeds, lang);
  if (result.reason === "no_speeds" && PICKED[request.action]) return t(request.action === "refill" ? T.noRefills : T.noAddons, lang);
  if (result.reason === "already") return t(request.action === "inactive" ? T.alreadyOff : T.alreadyOn, lang);
  const known = { refused: T.refused, taken: T.taken, no_speeds: T.noSpeeds, stale: T.stale, unsure: T.unsure } as const;
  const said = t(known[result.reason as keyof typeof known] ?? T.failed, lang);
  return result.detail ? `${said}\n${clip(result.detail, 300)}` : said;
}

// ── The step machine ────────────────────────────────────────────────────────

export type IspInput =
  | { type: "command"; lang: IspLang }
  | { type: "tap"; tap: IspTap }
  | { type: "text"; text: string };

export interface IspStep {
  /** What to store: the next waiting step, or null to clear. */
  pending: IspPending | null;
  /** What to send, if anything. A plain string is sent as text. */
  reply: Tappable | string | null;
  /** Set by a Confirm that matched the waiting step, or by a read. */
  run: IspRequest | null;
  /** The language to answer in when nothing was waiting to say it. */
  lang?: IspLang;
}

const idle = (reply: Tappable | string | null, pending: IspPending | null = null): IspStep => ({
  pending,
  reply,
  run: null,
});

/** A new nonce, so an older confirm for other days is dead, and the price is asked. */
function priceDays(pending: IspPending, days: number, newNonce: () => string): IspStep {
  const next: IspPending = { ...pending, nonce: newNonce() };
  return { pending: next, reply: null, run: { action: "adddays", kind: next.kind, value: next.value ?? "", quote: true, days } };
}

/** The plans for the account being drafted. An error ends the step. */
const askPlans = (pending: IspPending, page = 0): IspStep => ({
  pending,
  reply: null,
  run: { action: "newuser", kind: pending.kind, value: pending.value ?? "", quote: true, speeds: true, page },
});

/** "Edit details", one typed answer at a time: the username, a tap on the detail, the new value, the confirm. */
function editText(pending: IspPending, text: string, answer: IspTypedAnswer, newNonce: () => string): IspStep {
  const { lang } = pending;
  if (pending.stage === "await_confirm") {
    if (answer === "reject") return idle(t(T.cancelled, lang), null);
    if (answer === "confirm" && pending.value && pending.extra?.field) {
      return { pending: null, reply: null, run: { action: "edit", kind: "username", value: pending.value, field: pending.extra.field } };
    }
    return idle(ispConfirmMessage(pending), pending);
  }
  if (!pending.value) {
    const value = cleanIdentifier("username", text);
    if (!value) return idle(t(T.badUsername, lang), pending);
    const next: IspPending = { ...pending, value, extra: {}, nonce: newNonce() };
    return idle(ispEditFieldsMessage(next), next);
  }
  // A detail is chosen by a tap; typing here just asks again.
  const field = pending.extra?.field;
  if (!field) return idle(ispEditFieldsMessage(pending), pending);
  if (!text.trim() || text.length > 254) return idle(t(T.badEditValue, lang), pending);
  const next: IspPending = { ...pending, stage: "await_confirm", nonce: newNonce() };
  // The new value goes to the bridge once, with the question, and is kept nowhere here.
  return { pending: next, reply: null, run: { action: "edit", kind: "username", value: pending.value, quote: true, field, text } };
}

/** "-" or the word for it leaves an optional field empty. */
const SKIP = /^(-|ـ|تخطي|تخطّي|skip)$/i;

/** "New user", one typed answer at a time: username, name, phone, address, (a plan is tapped), password. */
function newUserText(pending: IspPending, text: string, newNonce: () => string): IspStep {
  const { lang, extra } = pending;
  if (pending.stage === "await_confirm") {
    if (extra?.ready) {
      const answer = parseIspAnswer(text);
      if (answer === "reject") return idle(t(T.cancelled, lang), null);
      if (answer === "confirm") return { pending: null, reply: null, run: { action: "newuser", kind: pending.kind, value: pending.value ?? "" } };
      return idle(ispConfirmMessage(pending), pending);
    }
    return parseIspAnswer(text) === "reject" ? idle(t(T.cancelled, lang), null) : askPlans(pending);
  }
  if (!pending.value) {
    const value = cleanIdentifier("username", text);
    if (!value || value.length < 3) return idle(t(T.askNewUsername, lang), pending);
    return idle(t(T.askNewName, lang), { ...pending, value, extra: {} });
  }
  if (extra?.name === undefined) {
    const name = cleanIdentifier("name", text);
    if (!name) return idle(t(T.badName, lang), pending);
    return idle(t(T.askPhone, lang), { ...pending, extra: { name } });
  }
  if (extra.phone === undefined) {
    const digits = text.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    const phone = SKIP.test(digits) ? "" : /^\+?[0-9 ()-]{6,20}$/.test(digits) ? digits : null;
    if (phone === null) return idle(t(T.badPhone, lang), pending);
    return idle(t(T.askAddress, lang), { ...pending, extra: { ...extra, phone } });
  }
  if (extra.service === undefined) {
    const address = SKIP.test(text.trim()) ? "" : cleanIdentifier("name", text);
    if (address === null) return idle(t(T.badAddress, lang), pending);
    return askPlans({ ...pending, stage: "await_confirm", extra: { ...extra, address }, nonce: newNonce() });
  }
  const password = text.trim();
  // A yes or a no is an answer to something, not a password.
  if (!/^[!-~]{4,32}$/.test(password) || parseIspAnswer(password)) return idle(t(T.badPassword, lang), pending);
  const next: IspPending = { ...pending, stage: "await_confirm", extra: { ...extra, ready: true }, nonce: newNonce() };
  return {
    pending: next,
    reply: null,
    run: {
      action: "newuser",
      kind: next.kind,
      value: next.value ?? "",
      quote: true,
      name: extra.name,
      // Empty ones are left out.
      phone: extra.phone || undefined,
      address: extra.address || undefined,
      service: extra.service,
      password,
    },
  };
}

/**
 * One move of the desk.
 *
 * `pending` is the stored step (already checked for expiry by the caller, who
 * passes null for an expired one and says so with `wasExpired`).
 */
export function ispStep(
  pending: IspPending | null,
  input: IspInput,
  newNonce: () => string,
  wasExpired = false,
): IspStep {
  const lang: IspLang =
    pending?.lang ?? (input.type === "command" ? input.lang : input.type === "tap" && input.tap.type === "action" ? input.tap.lang : "ar");

  if (input.type === "command") {
    return idle(ispMenuMessage(input.lang), null);
  }

  if (input.type === "tap") {
    const tap = input.tap;
    if (tap.type === "cancel") return idle(t(T.cancelled, lang), null);
    // The old "more" row, still in lists already sent, opens the menu.
    if (tap.type === "more" || tap.type === "menu") return idle(ispMenuMessage(tap.lang), null);
    if (tap.type === "group") return idle(ispGroupMessage(tap.group, tap.lang), null);
    if (tap.type === "categories") return idle(ispCategoriesMessage({}, tap.lang), null);
    if (tap.type === "category") {
      return { pending: null, reply: null, run: { action: "category", kind: null, value: tap.category, page: tap.page }, lang: tap.lang };
    }
    if (tap.type === "customer") return idle(ispCustomerMessage(tap.username, tap.lang, undefined, tap.others), null);
    // A tap on a customer's action is that action started with the customer already named.
    if (tap.type === "do") {
      const named: IspPending = { action: tap.action, kind: "username", stage: "await_value", value: null, extra: null, nonce: newNonce(), lang: tap.lang };
      const started = ispStep(named, { type: "text", text: tap.username }, newNonce);
      const moved = tap.action === "adddays" && tap.days && started.pending ? priceDays(started.pending, tap.days, newNonce) : started;
      // A read has no waiting step to say its language, so the move does.
      return { ...moved, lang: tap.lang };
    }
    if (tap.type === "newuser") {
      const fresh: IspPending = { action: "newuser", kind: "username", stage: "await_value", value: null, extra: null, nonce: newNonce(), lang: tap.lang };
      return ispStep(fresh, { type: "text", text: tap.username }, newNonce);
    }

    if (tap.type === "action") {
      if (tap.action === "remindon") {
        return idle(t(T.askPayNumber, tap.lang), { action: "remindon", kind: "username", value: null, stage: "await_value", lang: tap.lang, nonce: newNonce() });
      }
      // A list can be tapped with nothing waiting: the menu itself is the start.
      if (WHOLE_LIST.has(tap.action)) {
        return { pending: null, reply: null, run: { action: tap.action, kind: null, value: "" }, lang: tap.lang };
      }
      if (tap.action === "newuser") {
        return idle(`*${t(ACTION_LABEL.newuser, tap.lang)}*\n${t(T.askNewUsername, tap.lang)}`, {
          action: "newuser",
          kind: "username",
          stage: "await_value",
          value: null,
          extra: null,
          nonce: newNonce(),
          lang: tap.lang,
        });
      }
      if (tap.action === "find") {
        return idle(`*${t(ACTION_LABEL.find, tap.lang)}*\n${ispAskValue("name", tap.lang)}`, {
          action: "find",
          kind: "name",
          stage: "await_value",
          value: null,
          nonce: newNonce(),
          lang: tap.lang,
        });
      }
      if (USERNAME_ONLY.has(tap.action)) {
        return idle(`*${t(ACTION_LABEL[tap.action], tap.lang)}*\n${ispAskValue("username", tap.lang)}`, {
          action: tap.action,
          kind: "username",
          stage: "await_value",
          value: null,
          nonce: newNonce(),
          lang: tap.lang,
        });
      }
      const next: IspPending = {
        action: tap.action,
        kind: null,
        stage: "await_kind",
        value: null,
        nonce: newNonce(),
        lang: tap.lang,
      };
      return idle(ispKindMessage(tap.action, next.lang), next);
    }

    if (!pending) return idle(t(wasExpired ? T.expired : T.nothingWaiting, lang), null);

    if (tap.type === "field") {
      if (pending.action !== "edit" || pending.stage !== "await_value" || !pending.value || pending.extra?.field || tap.nonce !== pending.nonce) {
        return idle(t(T.expired, lang), pending);
      }
      const next: IspPending = { ...pending, extra: { field: tap.field }, nonce: newNonce() };
      return idle(askEditValue(tap.field, pending.lang), next);
    }

    if (tap.type === "kind") {
      if (pending.stage !== "await_kind") return idle(t(T.nothingWaiting, lang), pending);
      const next: IspPending = { ...pending, kind: tap.kind, stage: "await_value", value: null };
      return idle(ispAskValue(tap.kind, pending.lang), next);
    }

    // confirm / reject / speeds: only the step that carries this nonce, only at the confirm.
    if (pending.stage !== "await_confirm" || tap.nonce !== pending.nonce) {
      return idle(t(T.expired, lang), pending);
    }
    if (tap.type === "reject") return idle(t(T.cancelled, lang), null);
    if (!pending.kind || !pending.value) return idle(t(T.expired, lang), null);
    if (pending.action === "newuser" && (tap.type === "speeds" || tap.type === "speed")) {
      if (pending.extra?.ready) return idle(t(T.expired, lang), pending);
      if (tap.type === "speeds") return askPlans(pending, tap.page);
      if (tap.mode !== "n") return idle(t(T.expired, lang), pending);
      return idle(t(T.askPassword, lang), {
        ...pending,
        stage: "await_value",
        extra: { ...pending.extra, service: tap.service },
        nonce: newNonce(),
      });
    }
    if (tap.type === "days" || tap.type === "daylist") {
      if (pending.action !== "adddays") return idle(t(T.expired, lang), pending);
      if (tap.type === "daylist") return idle(ispDaysMessage(pending), pending);
      return priceDays(pending, tap.days, newNonce);
    }
    const mode = PICKED[pending.action];
    if (mode && (tap.type === "speeds" || tap.type === "speed")) {
      const asked = { action: pending.action, kind: pending.kind, value: pending.value, quote: true };
      if (tap.type === "speeds") return { pending, reply: null, run: { ...asked, page: tap.page } };
      if (tap.mode !== mode) return idle(t(T.expired, lang), pending);
      // A new nonce: the confirm on screen was for another pick.
      return { pending: { ...pending, nonce: newNonce() }, reply: null, run: { ...asked, service: tap.service } };
    }
    if (tap.type === "speeds" || tap.type === "speed") {
      if (!HAS_SPEEDS.has(pending.action) || (tap.type === "speed" && tap.mode !== "r" && tap.mode !== "c")) {
        return idle(t(T.expired, lang), pending);
      }
      const who = { kind: pending.kind, value: pending.value };
      if (tap.type === "speeds") {
        return { pending, reply: null, run: { action: pending.action, ...who, speeds: true, page: tap.page } };
      }
      // A new nonce: the confirm on screen was for another plan.
      const next: IspPending = { ...pending, action: tap.mode === "c" ? "changeservice" : "renew", nonce: newNonce() };
      return { pending: next, reply: null, run: { action: next.action, ...who, quote: true, service: tap.service } };
    }
    return {
      pending: null,
      reply: null,
      run: { action: pending.action, kind: pending.kind, value: pending.value, ...(pending.action === "edit" ? { field: pending.extra?.field } : {}) },
    };
  }

  // Typed text.
  const answer = parseIspAnswer(input.text);
  if (!pending) return idle(t(wasExpired ? T.expired : T.nothingWaiting, lang), null);
  if (answer === "cancel") return idle(t(T.cancelled, lang), null);
  if (pending.action === "newuser") return newUserText(pending, input.text, newNonce);
  if (pending.action === "edit") return editText(pending, input.text, answer, newNonce);
  // A reminder waiting for the payment number: the customer is already named.
  if (pending.action === "remind" && pending.value) {
    const pay = ispPayNumber(input.text);
    if (!pay) return idle(t(T.badPayNumber, lang), pending);
    return { pending: null, reply: null, run: { action: "remind", kind: "username", value: pending.value, text: pay } };
  }
  if (pending.action === "remindon" && pending.stage === "await_value") {
    const pay = ispPayNumber(input.text);
    if (!pay) return idle(t(T.badPayNumber, lang), pending);
    const next: IspPending = { ...pending, stage: "await_confirm", value: pay, nonce: newNonce() };
    return idle(ispConfirmMessage(next), next);
  }

  if (pending.stage === "await_value" && pending.kind) {
    const value = cleanIdentifier(pending.kind, input.text);
    if (!value) return idle(t(pending.kind === "username" ? T.badUsername : T.badName, lang), pending);
    if (READ_ONLY.has(pending.action)) {
      return { pending: null, reply: null, run: { action: pending.action, kind: pending.kind, value } };
    }
    const next: IspPending = { ...pending, stage: "await_confirm", value, nonce: newNonce() };
    // Days are chosen first; the price follows the choice.
    if (next.action === "adddays") return idle(ispDaysMessage(next), next);
    if (PRICED.has(next.action) || SWITCHES.has(next.action)) return { pending: next, reply: null, run: { action: next.action, kind: next.kind, value, quote: true } };
    return idle(ispConfirmMessage(next), next);
  }

  if (pending.stage === "await_confirm") {
    if (answer === "reject") return idle(t(T.cancelled, lang), null);
    if (answer === "confirm" && pending.kind && pending.value) {
      return {
        pending: null,
        reply: null,
        run: { action: pending.action, kind: pending.kind, value: pending.value },
      };
    }
    if (pending.action === "adddays") {
      const days = typedDays(input.text);
      return days ? priceDays(pending, days, newNonce) : idle(ispDaysMessage(pending), pending);
    }
    return idle(ispConfirmMessage(pending), pending);
  }

  // await_kind: a typed 1 / 2 picks the kind; anything else repeats the question.
  if (pending.stage === "await_kind") {
    const digit = input.text.trim();
    const kind: IspIdKind | null = digit === "1" ? "username" : digit === "2" ? "name" : null;
    if (!kind) return idle(ispKindMessage(pending.action, pending.lang), pending);
    return idle(ispAskValue(kind, pending.lang), { ...pending, kind, stage: "await_value", value: null });
  }

  return idle(t(T.nothingWaiting, lang), null);
}

/** What runs a confirmed step; the connected one is in `whatsappIspBridge.ts`. */
export type IspExecutor = (request: IspRequest) => Promise<IspResult>;
