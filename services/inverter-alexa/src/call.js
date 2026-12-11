// An emergency rings like a phone call. A Telegram bot cannot call, so the free
// CallMeBot service does; the owner authorises it once. It is told their
// Telegram name and one fixed sentence, never a reading: the details stay in
// the Telegram message.
const API = "https://api.callmebot.com/start.php";
const SENTENCE = "تنبيه طارئ من نظام الطاقة. شوف رسالة تلغرام.";
const VOICE = "ar-XA-Standard-B";
const GAP_MS = 10 * 60_000; // one emergency is one call
const TIMEOUT_MS = 60_000;
const ATTEMPTS = 4;
const RETRY_MS = 70_000; // longer than the service's 65 seconds between two calls to one person

const RECIPIENT = /^(@\w{4,32}|\+\d{7,15})$/;

/**
 * @param {{user?:string, fetchImpl?:typeof fetch, now?:()=>number, log?:(event:object)=>void}} [options]
 *   user: a Telegram "@name" or "+number"
 * @returns {null|((test?:boolean)=>Promise<boolean>)} null until a valid user is set;
 *   `test` calls even if one was just made
 */
export function caller({
  user, fetchImpl = fetch, now = () => Date.now(), log = () => {}, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const to = String(user ?? "").trim();
  if (!RECIPIENT.test(to)) return null;
  const url = `${API}?${new URLSearchParams({ user: to, text: SENTENCE, lang: VOICE, rpt: "2", cc: "no" })}`;
  let last = -Infinity;

  return async function ring(test = false) {
    if (!test && now() - last < GAP_MS) return false;
    last = now();
    let ok = false;
    let why;
    // The free service is sometimes flooded and skips the call: try again a few times.
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      ok = false;
      why = undefined;
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        ok = response.ok;
        // The service answers 200 even when it refuses: the reason is in the page.
        const page = ok ? await response.text?.().catch(() => "") : "";
        if (/not authori[sz]ed/i.test(page ?? "")) {
          ok = false;
          why = "not_authorized";
        } else if (/flood|too many users|call was skipped/i.test(page ?? "")) {
          ok = false;
          why = "busy";
        } else if (/within \d+ seconds/i.test(page ?? "")) {
          ok = false;
          why = "too_soon"; // the service allows one call to a person per 65 seconds
        } else if (/\berror\b/i.test(page ?? "")) {
          ok = false;
          why = "refused";
        }
      } catch {
        // The address holds the owner's name: nothing about the failure is logged.
      }
      log(why ? { event: "call", ok, why, attempt } : { event: "call", ok });
      if (ok || why === "not_authorized" || attempt === ATTEMPTS) break;
      await wait(RETRY_MS);
    }
    return ok;
  };
}
