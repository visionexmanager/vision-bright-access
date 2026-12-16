// What the owner types, in Lebanese Arabic, turned into steps. It is strict on
// purpose: these words switch things in the house, so a sentence with a word it
// does not know, or a "don't", is refused whole instead of half obeyed.

const DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** Spelling differences that do not change the meaning are removed. */
export const plain = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, "") // vowel marks and the stretching stroke
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ڤ/g, "ف")
    .replace(/[٠-٩]/g, (d) => DIGITS.indexOf(d))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const WHEN = "(?:بس|لما|لمن|اول ما|وقت ما|وقت|اذا|متي ما|بعد ما)";
const POWER = "(?:(?:ال)?(?:كهربا|كهربه|كهرباء|كهرب)(?: (?:ال)?دوله)?|(?:ال)?دوله)";
const COMES = "(?:تجي|تيجي|بتجي|اجت|اجا|ترجع|بترجع|رجعت)";
const GOES = "(?:تروح|بتروح|راحت|تقطع|بتقطع|قطعت|تنقطع|بتنقطع|انقطعت)";
const washer = "(?:(?:ال)?غساله )?(?:ال)?";

// Longest phrases first: the first that matches at a position wins.
const WORDS = [
  ["gridOn", `${WHEN} (?:${COMES} ${POWER}|${POWER} ${COMES})`],
  ["gridOff", `${WHEN} (?:${GOES} ${POWER}|${POWER} ${GOES})`],
  ["delay", "بعد (?:ساعه و ?نص|ساعه و ?ربع|ساعه الا ربع|نص ساعه|ربع ساعه|تلت ساعه|ساعتين|ساعه|دقيقتين|\\d{1,3} (?:دقيقه|دقايق|دقائق|ساعه|ساعات))"],
  ["night", "(?:بالليل|باليل|عشيه|ليلا|الليله)"],
  ["now", "(?:هلق|هلا|هلاء|حالا|فورا|الان)"],
  ["cancel", "(?:الغي|الغاء|كنسل|امحي)(?: كل)?(?: (?:ال)?(?:امر|اوامر|طلب))?"],
  ["list", "(?:شو )?(?:في )?(?:ال)?(?:اوامر|اوامري)"],
  ["plug1", `${washer}(?:فيستل|فستل|فيستيل|vestel|vistel)`],
  ["plug2", `${washer}(?:ناشيونال|ناسيونال|ناشونال|ناسونال|ناشنال|ناسنال|national)`],
  ["plug3", "(?:ال)?(?:جلايه|dishwasher|ديش ?واشر)"],
  ["heater1", "(?:ال)?سخان (?:ال)?(?:اخضر|خضرا)"],
  ["heater2", "(?:ال)?سخان (?:ال)?(?:موف|ليلكي|بنفسجي|mauve|purple)"],
  ["main", "(?:ال)?مفتاح(?: (?:ال)?(?:رئيسي|كبير|احمال(?: (?:ال)?تقيله)?))?"],
  ["whichHeater", "(?:ال)?(?:سخان|سخانين|سخانات)"],
  ["whichWasher", "(?:ال)?(?:غساله|غسالات|غسالتين)"],
  ["on", "(?:شغل(?:ي|و|لي|يلي|ها|يها|و لي)?|تشغل|دور(?:ي)?|ولع(?:ي)?)"],
  ["off", "(?:طفي(?:لي|ها|يها|هن)?|اطفي|تطفي|وقف(?:ي|لي)?|افصل(?:ي)?|سكر(?:ي)?)"],
  ["not", "(?:لا|ما|مش|بلا|بدون)"],
  ["filler", "(?:و|ثم|بعدين|بعدها|منها|كمان|لي|ياها|ياه|اياها|من فضلك|الله يخليك|لو سمحت|ممكن|فيك|يا|معلم|بوت|بدي|ياك|انك|تبع|هيدا|هيدي|عملي|اعملي)"],
].map(([type, pattern]) => [type, new RegExp(`^(?:${pattern})(?= |$)`)]);

const DEVICES = new Set(["plug1", "plug2", "plug3", "heater1", "heater2", "main"]);

function minutes(phrase) {
  const rest = phrase.replace("بعد ", "");
  const named = { "نص ساعه": 30, "ربع ساعه": 15, "تلت ساعه": 20, ساعتين: 120, ساعه: 60, دقيقتين: 2 };
  if (rest in named) return named[rest];
  if (/الا ربع/.test(rest)) return 45;
  if (/نص/.test(rest)) return 90;
  if (/ربع/.test(rest)) return 75;
  const [count, unit] = rest.split(" ");
  return Number(count) * (unit.startsWith("ساع") ? 60 : 1);
}

function tokens(text) {
  const out = [];
  let rest = plain(text);
  while (rest) {
    // "و" is written stuck to the next word.
    const found = WORDS.find(([, re]) => re.test(rest));
    if (found) {
      const word = found[1].exec(rest)[0];
      out.push({ type: found[0], word });
      rest = rest.slice(word.length).trim();
    } else if (rest.startsWith("و") && WORDS.some(([, re]) => re.test(rest.slice(1)))) {
      rest = rest.slice(1);
    } else {
      const word = rest.split(" ")[0];
      out.push({ type: "unknown", word });
      rest = rest.slice(word.length).trim();
    }
  }
  return out;
}

const refuse = (problem) => ({ kind: "problem", problem });

/**
 * Null when the words are not an order at all (so the bot stays quiet);
 * otherwise {kind:"cancel"|"list"}, {kind:"problem", problem} or
 * {kind:"order", trigger:"gridOn"|"gridOff"|null, night, steps:[{device, action, after}]}.
 */
export function readOrder(text) {
  const all = tokens(text);
  const has = (test) => all.some((t) => test(t.type));
  if (all[0]?.type === "cancel") return { kind: "cancel" };
  if (all.length === 1 && all[0].type === "list") return { kind: "list" };
  const thing = has((t) => DEVICES.has(t) || t === "whichHeater" || t === "whichWasher");
  const verbOrWhen = has((t) => ["on", "off", "gridOn", "gridOff"].includes(t));
  const startsLikeOne = ["on", "off", "gridOn", "gridOff"].includes(all.find((t) => t.type !== "filler")?.type);
  if (!(thing && verbOrWhen) && !startsLikeOne) return null;

  const unknown = all.filter((t) => t.type === "unknown").map((t) => t.word);
  if (unknown.length) return refuse(`ما فهمت: «${unknown.slice(0, 4).join(" ")}».`);
  if (has((t) => t === "not")) return refuse("فيها نفي، وما بدي أفهمها غلط. قلّي شو أعمل، مش شو ما أعمل.");
  if (has((t) => t === "whichHeater")) return refuse("أي سخان، الأخضر ولا الموف؟");
  if (has((t) => t === "whichWasher")) return refuse("أي غسالة، فيستل ولا ناشيونال؟");

  let trigger = null;
  let night = false;
  let action = null;
  let wait = 0;
  let held = [];
  let clause = 0; // where the steps of the last verb start
  const steps = [];
  const add = (device) => {
    steps.push({ device, action, after: wait });
    wait = 0;
  };
  for (const { type, word } of all) {
    if (type === "gridOn" || type === "gridOff") {
      if (trigger || steps.length) return refuse("قول «بس تجي الدولة» أو «بس تقطع» مرة وحدة، بأول الأمر.");
      trigger = type;
    } else if (type === "night") night = true;
    else if (type === "delay") {
      wait += minutes(word);
      action = null;
    } else if (type === "on" || type === "off") {
      action = type;
      clause = steps.length;
      for (const device of held.splice(0)) add(device);
    } else if (DEVICES.has(type)) {
      if (action) add(type);
      else held.push(type);
    }
  }
  if (held.length) return refuse("شو أعمل فيه، شغّل ولا طفّي؟");
  if (!steps.length) return refuse("شو بدك شغّل أو طفّي؟");
  // "شغّل الجلاية بعد ساعة": a time at the end belongs to what was said just before it.
  if (wait) {
    if (steps[clause].after) return refuse("في وقتين لنفس الخطوة.");
    steps[clause].after = wait;
  }
  if (steps.reduce((sum, s) => sum + s.after, 0) > 24 * 60) return refuse("أطول وقت هو يوم واحد.");
  return { kind: "order", trigger, night, steps };
}
