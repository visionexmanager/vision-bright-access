// An emergency rings like a phone call. A Telegram bot cannot call, so the free
// CallMeBot service does; the owner authorises it once. It is told their
// Telegram name and one fixed sentence, never a reading: the details stay in
// the Telegram message.
const API = "https://api.callmebot.com/start.php";
const SENTENCE = "تنبيه طارئ من نظام الطاقة. شوف رسالة تلغرام.";
const VOICE = "ar-XA-Standard-B";
const GAP_MS = 10 * 60_000; // one emergency is one call
const TIMEOUT_MS = 60_000;

const RECIPIENT = /^(@\w{4,32}|\+\d{7,15})$/;

/**
 * @param {{user?:string, fetchImpl?:typeof fetch, now?:()=>number, log?:(event:object)=>void}} [options]
 *   user: a Telegram "@name" or "+number"
 * @returns {null|((test?:boolean)=>Promise<boolean>)} null until a valid user is set;
 *   `test` calls even if one was just made
 */
export function caller({ user, fetchImpl = fetch, now = () => Date.now(), log = () => {} } = {}) {
  const to = String(user ?? "").trim();
  if (!RECIPIENT.test(to)) return null;
  const url = `${API}?${new URLSearchParams({ user: to, text: SENTENCE, lang: VOICE, rpt: "2", cc: "no" })}`;
  let last = -Infinity;

  return async function ring(test = false) {
    if (!test && now() - last < GAP_MS) return false;
    last = now();
    let ok = false;
    let why;
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      ok = response.ok;
      // The service answers 200 even when it refuses: the reason is in the page.
      const page = ok ? await response.text?.().catch(() => "") : "";
      if (/not authori[sz]ed/i.test(page ?? "")) {
        ok = false;
        why = "not_authorized";
      }
    } catch {
      // The address holds the owner's name: nothing about the failure is logged.
    }
    log(why ? { event: "call", ok, why } : { event: "call", ok });
    return ok;
  };
}
