// Spoken answers, English and Arabic. Pure functions: readings in, text out.
// Output is plain text (no SSML), so nothing here can inject markup.

const r0 = (n) => String(Math.round(n));
const r1 = (n) => String(Math.round(n * 10) / 10);

const TEXT = {
  en: {
    unknown: (what) => `I could not find ${what} in the inverter data.`,
    battery: (v) =>
      `The battery is at ${r0(v.batteryPercent)} percent` +
      (v.batteryVolts !== undefined ? `, ${r1(v.batteryVolts)} volts` : "") +
      (v.batteryState === "charging" ? ", and it is charging" : v.batteryState === "discharging" ? ", and it is discharging" : "") +
      ".",
    load: (v) =>
      `The house is using ${r0(v.loadWatts)} watts` +
      (v.loadPercent !== undefined ? `, which is ${r0(v.loadPercent)} percent of the inverter capacity` : "") +
      ".",
    loadPercentOnly: (v) => `The inverter load is ${r0(v.loadPercent)} percent.`,
    solar: (v) => (v.pvWatts > 5 ? `The solar panels are producing ${r0(v.pvWatts)} watts.` : "The solar panels are not producing power right now."),
    grid: (v) => (v.gridOn ? `The grid power is on, at ${r0(v.gridVolts)} volts.` : "The grid power is off. The house is running on solar and battery."),
    mode: (v) => `The inverter is in ${v.mode} mode.`,
    temperature: (v) => `The inverter temperature is ${r0(v.temperature)} degrees.`,
    stale: (minutes) => `Note: this reading is about ${minutes} minutes old.`,
    failed: "I could not reach the inverter service right now. Please try again in a minute.",
    notConfigured: "The inverter account is not set up yet.",
    welcome: "Inverter monitor. You can ask: what is the battery level, how much power is the house using, are the panels producing, or is the grid on.",
    help: "Ask me things like: battery level, house load, solar power, grid status, or give me a full status.",
    goodbye: "Goodbye.",
    fallback: "I did not understand. You can ask about the battery, the load, the solar power or the grid.",
  },
  ar: {
    unknown: (what) => `ما لقيت ${what} بمعلومات الإنفيرتر.`,
    battery: (v) =>
      `البطارية على ${r0(v.batteryPercent)} بالمية` +
      (v.batteryVolts !== undefined ? `، ${r1(v.batteryVolts)} فولت` : "") +
      (v.batteryState === "charging" ? "، وعم تشحن هلق" : v.batteryState === "discharging" ? "، وعم تفرغ هلق" : "") +
      ".",
    load: (v) =>
      `البيت عم يستهلك ${r0(v.loadWatts)} واط` +
      (v.loadPercent !== undefined ? `، يعني ${r0(v.loadPercent)} بالمية من قدرة الإنفيرتر` : "") +
      ".",
    loadPercentOnly: (v) => `حمل الإنفيرتر ${r0(v.loadPercent)} بالمية.`,
    solar: (v) => (v.pvWatts > 5 ? `الألواح عم تنتج ${r0(v.pvWatts)} واط.` : "الألواح ما عم تنتج هلق."),
    grid: (v) =>
      v.gridOn
        ? `كهربا الدولة موجودة، ${r0(v.gridVolts)} فولت.`
        : "كهربا الدولة قاطعة. البيت عم يشتغل على الشمس والبطارية.",
    mode: (v) => `الإنفيرتر بوضع ${v.mode}.`,
    temperature: (v) => `حرارة الإنفيرتر ${r0(v.temperature)} درجة.`,
    stale: (minutes) => `ملاحظة: هيدي القراءة عمرها حوالي ${minutes} دقيقة.`,
    failed: "ما قدرت أوصل للإنفيرتر هلق. جرّب بعد دقيقة.",
    notConfigured: "حساب الإنفيرتر لسا ما انضبط.",
    welcome: "مراقب الإنفيرتر. فيك تسأل: أديه نسبة البطارية، قديش عم يستهلك البيت، هل الألواح عم تنتج، أو هل في كهربا الدولة.",
    help: "اسألني مثلاً: أديه نسبة البطارية، قديش الاستهلاك، قديش عم تنتج الألواح، هل إجت كهربا الدولة، أو قلّي كل شي.",
    goodbye: "مع السلامة.",
    fallback: "ما فهمت عليك. فيك تسأل عن البطارية أو الاستهلاك أو الألواح أو كهربا الدولة.",
  },
};

const NAMES = {
  en: { battery: "the battery level", load: "the load", solar: "the solar power", grid: "the grid voltage" },
  ar: { battery: "نسبة البطارية", load: "الاستهلاك", solar: "إنتاج الألواح", grid: "جهد الشبكة" },
};

export const languageOf = (locale) => (String(locale ?? "").toLowerCase().startsWith("ar") ? "ar" : "en");
export const messages = (locale) => TEXT[languageOf(locale)];

/** @param {"battery"|"load"|"solar"|"grid"|"status"} topic */
export function answer(topic, readings, locale) {
  const lang = languageOf(locale);
  const t = TEXT[lang];
  const names = NAMES[lang];
  const has = (k) => readings[k] !== undefined;

  switch (topic) {
    case "battery":
      return has("batteryPercent") ? t.battery(readings) : t.unknown(names.battery);
    case "load":
      if (has("loadWatts")) return t.load(readings);
      return has("loadPercent") ? t.loadPercentOnly(readings) : t.unknown(names.load);
    case "solar":
      return has("pvWatts") ? t.solar(readings) : t.unknown(names.solar);
    case "grid":
      return has("gridOn") ? t.grid(readings) : t.unknown(names.grid);
    case "status": {
      const parts = [];
      if (has("batteryPercent")) parts.push(t.battery(readings));
      if (has("loadWatts") || has("loadPercent")) parts.push(answer("load", readings, locale));
      if (has("pvWatts")) parts.push(t.solar(readings));
      if (has("gridOn")) parts.push(t.grid(readings));
      if (has("temperature")) parts.push(t.temperature(readings));
      return parts.length ? parts.join(" ") : t.unknown(names.battery);
    }
    default:
      return t.fallback;
  }
}
