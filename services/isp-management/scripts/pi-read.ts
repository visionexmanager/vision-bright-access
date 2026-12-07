// Run on the owner's own computer: `npm run pi:read -- <PI address> <PI username>`.
// Reads one test subscriber through the same client and mapper the service uses.
// Only the login is a POST; everything else is a GET, so nothing can change.
// The screen shows that subscriber to the owner. The report file holds paths,
// status codes and field names only, never a value.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PiClient } from "../src/providers/pi/client.js";
import { PI_CONTRACT as C } from "../src/providers/pi/contract.js";
import { mapCustomer, mapService, unwrapList, unwrapObject } from "../src/providers/pi/mapper.js";
import { shapeOf } from "../src/providers/pi/shape.js";
import { clipboard, prompter } from "./prompt.js";

const { ask, close } = prompter();
const reportFile = join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share"), "visionex-isp", "pi-read-report.json");
const STATUS = { ACTIVE: "شغّال", SUSPENDED: "موقوف", EXPIRED: "منتهي", TERMINATED: "ملغى", UNKNOWN: "البرنامج ما فهمها" } as const;

try {
  const [address, username] = process.argv.slice(2);
  if (!address || !username) throw new Error("ناقص العنوان أو اسم المستخدم بالأمر.");
  const password = (await ask("اكتب كلمة سر PI، وبعدين Enter (ما رح تبين): ", true)) || clipboard();
  const test = (await ask("اكتب اسم مستخدم المشترك التجريبي، وبعدين Enter: ")).trim();
  if (!password || !/^[A-Za-z0-9._@-]{1,64}$/.test(test)) throw new Error("ناقص كلمة السر، أو اسم المشترك فيه حروف مش مسموحة. ما صار أي دخول.");

  let last = 0;
  const pi = new PiClient({
    baseUrl: new URL(address).origin,
    username,
    password,
    fetchImpl: async (url, init) => {
      if ((init?.method ?? "GET") !== "GET" && new URL(String(url)).pathname !== "/api/token/") throw new Error("blocked");
      const res = await fetch(url, init);
      last = res.status;
      return res;
    },
  });

  const results: unknown[] = [];
  const hide = (value: unknown) => JSON.parse(JSON.stringify(value).split(JSON.stringify(test)).join('"<subscriber>"')) as unknown;
  async function read(label: string, path: string, query?: Record<string, string>, by = "") {
    last = 0;
    let body: unknown = null;
    try {
      body = await pi.get(path, query);
    } catch (error) {
      // A refused login stops everything: retrying it could lock the account.
      if (String((error as Error).message).startsWith("PI login")) throw new Error("الدخول ما مشي. تأكد من كلمة السر، وما تعيد كتير مرات.");
    }
    const ok = body !== null && typeof body === "object";
    results.push({ path, params: Object.keys(query ?? {}), by, status: last, ok, shape: ok ? hide(shapeOf(body)) : null });
    console.log(`${label}: ${ok ? "تمام" : `ما مشي (رقم ${last})`}`);
    return ok ? body : null;
  }

  console.log("عم اقرا...");
  const list = await read("البحث عن المشترك", C.usersList.path, { [C.usersList.searchParam]: test, [C.usersList.sizeParam]: "3" });
  const row = unwrapList(list).find((r) => mapCustomer(r)?.username.toLowerCase() === test.toLowerCase());
  console.log(row ? "لقيت المشترك بنتيجة البحث." : "البحث ما رجّع هالمشترك.");
  const id = row ? mapCustomer(row)?.externalId : undefined;

  const detail: Record<string, unknown> = {};
  for (const [label, key] of [["معلومات المشترك", "userGet"], ["الملخص", "userOverview"], ["الفواتير", "userInvoices"], ["التعبئات", "userRefills"]] as const) {
    const { path, idParam } = C[key];
    // The adapter sends the username; the panel may want its own number instead.
    let body = await read(label, path, { [idParam]: test }, "username");
    if (body === null && id && id !== test) body = await read(`${label} برقم المشترك`, path, { [idParam]: id }, "id");
    detail[key] = body;
  }
  await read("الاتصالات الحالية", C.sessionsList.path, { [C.sessionsList.userParam]: test });
  await read("الإحصاءات العامة", C.stats.path);

  const source = unwrapObject(detail.userGet) ?? row;
  const mapped: string[] = [];
  if (source) {
    const customer = mapCustomer(source);
    const service = mapService(source, test);
    const shown: [string, string, string | undefined][] = [
      ["status", "الحالة", STATUS[service.status]],
      ["fullName", "الاسم", customer?.fullName],
      ["package", "الباقة", service.package],
      ["expirationDate", "تاريخ الانتهاء", service.expirationDate?.slice(0, 10)],
    ];
    console.log("--- شو فهم البرنامج ---");
    for (const [field, label, value] of shown) {
      console.log(`${label}: ${value ?? "ما لقيها"}`);
      if (value && !(field === "status" && service.status === "UNKNOWN")) mapped.push(field);
    }
  }

  mkdirSync(join(reportFile, ".."), { recursive: true });
  writeFileSync(reportFile, JSON.stringify({ foundInList: Boolean(row), mapped, results }, null, 2));
  console.log("خلص الفحص. رجاع عالمحادثة وقول: خلصت.");
} catch (error) {
  console.error((error as Error)?.message ?? "صار خطأ");
  process.exitCode = 1;
} finally {
  close();
}
