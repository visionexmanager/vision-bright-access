// Spoken answers, English and Arabic. Pure functions: readings in, text out.
// Output is plain text (no SSML), so nothing here can inject markup.
import { arDuration } from "./insights.js";

const r0 = (n) => String(Math.round(n));
const r1 = (n) => String(Math.round(n * 10) / 10);

// Three different "amps" exist and are never mixed: panel side (DC), battery side
// (DC), and the house (AC). Production is compared with consumption on the house
// side only.
const houseVolts = (v) => (v.outputVolts >= 180 ? v.outputVolts : 220);
const houseAmps = (watts, v) => r1(watts / houseVolts(v));
const producing = (v) => v.pvWatts > 5;

// With a full battery the inverter takes from the panels only what is being used,
// so a small number does not mean the panels cannot give more.
export const heldBack = (v) =>
  producing(v) &&
  v.batteryPercent >= 95 &&
  v.loadWatts !== undefined &&
  (v.dischargeAmps ?? 0) <= 2 &&
  v.pvWatts <= v.loadWatts + (v.chargeAmps ?? 0) * (v.batteryVolts ?? 0) + 300;

// Which way the gap between production and consumption goes, in house amps.
const gap = (v) => {
  const amps = (v.pvWatts - v.loadWatts) / houseVolts(v);
  return { amps: r1(Math.abs(amps)), side: Math.abs(amps) < 0.3 ? "even" : amps > 0 ? "over" : "under" };
};
const shortfallSource = (v) => ((v.dischargeAmps ?? 0) > 0.5 ? "battery" : v.gridOn ? "grid" : null);

const kw = (w, kilo, watt) => (w >= 1000 ? `${r1(w / 1000)} ${kilo}` : `${r0(w)} ${watt}`);
const enPower = (w) => kw(w, "kilowatts", "watts");
const arPower = (w) => kw(w, "كيلو واط", "واط");

const enMode = (mode) => mode.replace(/\s*mode$/i, "");
const AR_MODES = [
  [/off.?grid/i, "التشغيل بلا كهربا الدولة"],
  [/batter/i, "البطارية"],
  [/line|mains|grid|utility|bypass/i, "كهربا الدولة"],
  [/stand.?by/i, "الانتظار"],
  [/fault/i, "العطل"],
];
const arMode = (mode) => AR_MODES.find(([pattern]) => pattern.test(mode))?.[1] ?? mode;

const TEXT = {
  en: {
    unknown: (what) => `I could not find ${what} in the inverter data.`,
    battery: (v) =>
      `The battery is at ${r0(v.batteryPercent)} percent` +
      (v.batteryVolts !== undefined ? `, ${r1(v.batteryVolts)} volts` : "") +
      (v.batteryState === "charging"
        ? `, and it is charging${v.chargeAmps ? ` at ${r0(v.chargeAmps)} amps DC` : ""}`
        : v.batteryState === "discharging"
          ? `, and it is discharging${v.dischargeAmps ? ` at ${r0(v.dischargeAmps)} amps DC` : ""}`
          : "") +
      ".",
    load: (v) =>
      `The house is using ${enPower(v.loadWatts)}, about ${houseAmps(v.loadWatts, v)} amps at ${r0(houseVolts(v))} volts` +
      (v.loadPercent !== undefined ? `, which is ${r0(v.loadPercent)} percent of the inverter capacity` : "") +
      ".",
    loadPercentOnly: (v) => `The inverter load is ${r0(v.loadPercent)} percent.`,
    solar: (v) =>
      producing(v)
        ? `The solar panels are producing ${enPower(v.pvWatts)}, equal to about ${houseAmps(v.pvWatts, v)} amps at ${r0(houseVolts(v))} volts.`
        : "The solar panels are not producing power right now.",
    houseUses: (v) => `The house is using ${houseAmps(v.loadWatts, v)} amps.`,
    panelSide: (v) =>
      `On the panel wires that is ${r1(v.pvAmps)} amps DC${v.pvVolts !== undefined ? ` at ${r0(v.pvVolts)} volts` : ""}.`,
    heldBack: "The battery is almost full, so the inverter is probably taking only what is needed. The panels may be able to give more.",
    compare: (v) => {
      const { amps, side } = gap(v);
      const source = shortfallSource(v);
      return (
        `At ${r0(houseVolts(v))} volts, the panels give ${houseAmps(v.pvWatts, v)} amps and the house uses ${houseAmps(v.loadWatts, v)} amps. ` +
        (side === "even"
          ? "That is about even."
          : side === "over"
            ? `There are ${amps} amps to spare.`
            : `You are ${amps} amps short${source ? `, coming from the ${source}` : ""}.`)
      );
    },
    today: (v) => `The platform says the panels have produced ${r1(v.energyTodayKwh)} kilowatt hours today.`,
    grid: (v) => (v.gridOn ? `The grid power is on, at ${r0(v.gridVolts)} volts.` : "The grid power is off. The house is running on solar and battery."),
    mode: (v) =>
      `The inverter is in ${enMode(v.mode)} mode.` + (v.outputPriority ? ` Output priority: ${v.outputPriority}.` : ""),
    temperature: (v) => `The inverter temperature is ${r0(v.temperature)} degrees.`,
    stale: (minutes) => `Note: this reading is about ${minutes} minutes old.`,
    // Said instead of the readings, never beside them.
    noData: ({ kind, minutes }) =>
      "I have no current information. " +
      (kind === "old"
        ? `The inverter has not sent anything to the platform for about ${minutes < 90 ? `${r0(minutes)} minutes` : `${r0(minutes / 60)} hours`}. Check its Wi-Fi.`
        : kind === "undated"
          ? "The platform is not saying when its reading was taken, so it cannot be trusted."
          : kind === "refused"
            ? "The inverter platform refused the request."
            : "I cannot reach the inverter platform."),
    failed: "I could not reach the inverter service right now. Please try again in a minute.",
    notConfigured: "The inverter account is not set up yet.",
    welcome: "Inverter monitor. You can ask: what is the battery level, how much power is the house using, are the panels producing, do the panels cover the house, or is the grid on.",
    help: "Ask me things like: battery level, house load, solar power, compare production with consumption, today's production, grid status, inverter mode, or give me a full status.",
    goodbye: "Goodbye.",
    fallback: "I did not understand. You can ask about the battery, the load, the solar power or the grid.",
  },
  ar: {
    unknown: (what) => `ما لقيت ${what} بمعلومات الإنفيرتر.`,
    battery: (v) =>
      `البطارية على ${r0(v.batteryPercent)} بالمية${v.batteryEstimated ? " (تقدير)" : ""}` +
      (v.batteryVolts !== undefined ? `، ${r1(v.batteryVolts)} فولت` : "") +
      (v.batteryState === "charging"
        ? `، وعم تشحن هلق${v.chargeAmps ? ` بـ ${r0(v.chargeAmps)} أمبير على خط البطارية` : ""}`
        : v.batteryState === "discharging"
          ? `، وعم تفرغ هلق${v.dischargeAmps ? ` بـ ${r0(v.dischargeAmps)} أمبير من خط البطارية` : ""}`
          : "") +
      ".",
    load: (v) =>
      `البيت عم يستهلك ${arPower(v.loadWatts)}، يعني حوالي ${houseAmps(v.loadWatts, v)} أمبير على ${r0(houseVolts(v))} فولت` +
      (v.loadPercent !== undefined ? `، وهيدا ${r0(v.loadPercent)} بالمية من قدرة الإنفيرتر` : "") +
      ".",
    loadPercentOnly: (v) => `حمل الإنفيرتر ${r0(v.loadPercent)} بالمية.`,
    solar: (v) =>
      producing(v)
        ? `الألواح عم تنتج ${arPower(v.pvWatts)}، يعني بتعادل حوالي ${houseAmps(v.pvWatts, v)} أمبير على كهربا البيت ${r0(houseVolts(v))} فولت.`
        : "الألواح ما عم تنتج هلق.",
    houseUses: (v) => `والبيت عم يصرف ${houseAmps(v.loadWatts, v)} أمبير.`,
    panelSide: (v) =>
      `أما على خط الألواح نفسه: ${r1(v.pvAmps)} أمبير تيار مستمر${v.pvVolts !== undefined ? ` على ${r0(v.pvVolts)} فولت` : ""}.`,
    heldBack: "البطارية شبه مليانة، فالإنفيرتر غالباً عم ياخد من الألواح بس قد الحاجة. يمكن الألواح فيها تعطي أكتر.",
    compare: (v) => {
      const { amps, side } = gap(v);
      const source = shortfallSource(v);
      return (
        `على ${r0(houseVolts(v))} فولت: الألواح عم تعطي ${houseAmps(v.pvWatts, v)} أمبير، والبيت عم يصرف ${houseAmps(v.loadWatts, v)} أمبير. ` +
        (side === "even"
          ? "يعني قد بعضن تقريباً."
          : side === "over"
            ? `في زيادة ${amps} أمبير.`
            : `في نقص ${amps} أمبير${source === "battery" ? "، عم يجو من البطارية" : source === "grid" ? "، عم يجو من كهربا الدولة" : ""}.`)
      );
    },
    today: (v) => `حسب المنصة، الألواح أنتجت اليوم ${r1(v.energyTodayKwh)} كيلو واط ساعة.`,
    grid: (v) =>
      v.gridOn
        ? `كهربا الدولة موجودة، ${r0(v.gridVolts)} فولت.`
        : "كهربا الدولة قاطعة. البيت عم يشتغل على الشمس والبطارية.",
    mode: (v) => `الإنفيرتر بوضع ${arMode(v.mode)}.` + (v.outputPriority ? ` أولوية التغذية: ${v.outputPriority}.` : ""),
    temperature: (v) => `حرارة الإنفيرتر ${r0(v.temperature)} درجة.`,
    stale: (minutes) => `هيدي القراءة من قبل ${minutes === 2 ? "دقيقتين" : minutes <= 10 ? `${minutes} دقايق` : `${minutes} دقيقة`}.`,
    noData: ({ kind, minutes }) =>
      "ما عندي معلومات هلق. السبب: " +
      (kind === "old"
        ? `الإنفيرتر ما بعت شي للمنصة من ${arDuration(minutes)}. تأكد من قطعة الواي فاي تبعه.`
        : kind === "undated"
          ? "المنصة ما عم تقول إمتى انأخدت القراءة، فما فيني أعتمد عليها."
          : kind === "refused"
            ? "منصة الشركة رفضت الطلب."
            : "ما عم اقدر أوصل لمنصة الشركة."),
    failed: "ما قدرت أوصل للإنفيرتر هلق. جرّب بعد دقيقة.",
    notConfigured: "حساب الإنفيرتر لسا ما انضبط.",
    welcome: "نظام الطاقة. فيك تسأل: أديه نسبة البطارية، قديش عم يستهلك البيت، قديش عم تنتج الألواح، هل الألواح مكفية، أو هل في كهربا الدولة.",
    help: "اسألني مثلاً: أديه نسبة البطارية، قديش الاستهلاك، قديش عم تنتج الألواح، هل الألواح مكفية، قديش أنتجنا اليوم، هل إجت كهربا الدولة، على شو شغال البيت، أو قلّي كل شي.",
    goodbye: "مع السلامة.",
    fallback: "ما فهمت عليك. فيك تسأل عن البطارية أو الاستهلاك أو الألواح أو كهربا الدولة.",
  },
};

const NAMES = {
  en: { battery: "the battery level", load: "the load", solar: "the solar power", grid: "the grid voltage", today: "today's production", mode: "the inverter mode" },
  ar: { battery: "نسبة البطارية", load: "الاستهلاك", solar: "إنتاج الألواح", grid: "جهد الشبكة", today: "إنتاج اليوم", mode: "وضع الإنفيرتر" },
};

export const languageOf = (locale) => (String(locale ?? "").toLowerCase().startsWith("ar") ? "ar" : "en");
export const messages = (locale) => TEXT[languageOf(locale)];

/** @param {"battery"|"load"|"solar"|"grid"|"compare"|"today"|"mode"|"status"} topic */
export function answer(topic, readings, locale) {
  const lang = languageOf(locale);
  const t = TEXT[lang];
  const names = NAMES[lang];
  const has = (k) => readings[k] !== undefined;
  const join = (...parts) => parts.filter(Boolean).join(" ");
  const note = () => (heldBack(readings) ? t.heldBack : "");

  switch (topic) {
    case "battery":
      return has("batteryPercent") ? t.battery(readings) : t.unknown(names.battery);
    case "load":
      if (has("loadWatts")) return t.load(readings);
      return has("loadPercent") ? t.loadPercentOnly(readings) : t.unknown(names.load);
    case "solar":
      if (!has("pvWatts")) return t.unknown(names.solar);
      if (!producing(readings)) return t.solar(readings);
      return join(
        t.solar(readings),
        has("loadWatts") && t.houseUses(readings),
        has("pvAmps") && t.panelSide(readings),
        note(),
      );
    case "compare":
      if (!has("pvWatts")) return t.unknown(names.solar);
      if (!has("loadWatts")) return t.unknown(names.load);
      return join(t.compare(readings), note());
    case "today":
      return has("energyTodayKwh") ? t.today(readings) : t.unknown(names.today);
    case "mode":
      return has("mode") ? t.mode(readings) : t.unknown(names.mode);
    case "grid":
      return has("gridOn") ? t.grid(readings) : t.unknown(names.grid);
    case "status": {
      const text = join(
        has("batteryPercent") && t.battery(readings),
        (has("loadWatts") || has("loadPercent")) && answer("load", readings, locale),
        has("pvWatts") && t.solar(readings),
        note(),
        has("gridOn") && t.grid(readings),
        has("temperature") && t.temperature(readings),
      );
      return text || t.unknown(names.battery);
    }
    default:
      return t.fallback;
  }
}
