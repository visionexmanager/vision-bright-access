// Answers that need more than the live readings: estimates from the battery and
// heater sizes, and summaries of the last days. Lebanese Arabic, plain text.

const RESERVE_PERCENT = 10; // a lithium bank is not run down to zero
const EFFICIENCY = 0.9; // lost between the battery and the house
const WEEKDAYS = ["الأحد", "الإثنين", "التلاتا", "الأربعا", "الخميس", "الجمعة", "السبت"];

const r0 = (n) => Math.round(n);
const r1 = (n) => Math.round(n * 10) / 10;
export const arPower = (w) => (w >= 1000 ? `${r1(w / 1000)} كيلو واط` : `${r0(w)} واط`);

const count = (n, one, two, few) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${one}`);

/** "ساعتين و20 دقيقة", to the nearest five minutes. */
export function arDuration(minutes) {
  const total = r0(minutes / 5) * 5;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  const parts = [];
  if (hours) parts.push(count(hours, "ساعة", "ساعتين", "ساعات"));
  if (rest) parts.push(count(rest, "دقيقة", "دقيقتين", "دقايق"));
  return parts.join(" و") || "أقل من 5 دقايق";
}

const discharging = (v) => (v.dischargeAmps ?? 0) > 0.5;

/** How long the battery lasts. */
export function runtime(v, { batteryWh }) {
  if (!batteryWh) return "سعة البطاريات مش مضبوطة بعد.";
  if (v.batteryPercent === undefined) return "ما لقيت نسبة البطارية بمعلومات الإنفيرتر.";
  const percent = r0(v.batteryPercent);
  const usable = (batteryWh * (v.batteryPercent - RESERVE_PERCENT)) / 100;
  if (usable <= 0) return `البطارية على ${percent} بالمية، يعني تقريباً خالصة. خفّف المصروف.`;

  let drain;
  let when = "";
  if (discharging(v) && v.batteryVolts) {
    drain = v.dischargeAmps * v.batteryVolts;
  } else {
    if (v.loadWatts === undefined) return "ما لقيت الاستهلاك بمعلومات الإنفيرتر.";
    drain = v.loadWatts / EFFICIENCY - (v.pvWatts ?? 0);
    if (v.gridOn) when = "إذا قطعت الدولة هلق: ";
  }
  if (drain <= 30) return `البطارية على ${percent} بالمية، والألواح مغطّية المصروف هلق، فما عم تنقص.`;

  const minutes = (usable / drain) * 60;
  const lasts = minutes > 48 * 60 ? "أكتر من يومين" : `حوالي ${arDuration(minutes)}`;
  return (
    `البطارية على ${percent} بالمية. ${when}على سحب ${arPower(drain)} بتكفّي ${lasts} ` +
    `لحد ما توصل لـ${RESERVE_PERCENT} بالمية. هيدا تقدير.`
  );
}

/** Whether the water heater can be switched on now, assuming it is off. */
export function heater(v, { batteryWh, heaterWatts }) {
  if (!heaterWatts) return "قدرة السخان مش مضبوطة بعد.";
  if (v.loadWatts === undefined) return "ما لقيت الاستهلاك بمعلومات الإنفيرتر.";
  const total = v.loadWatts + heaterWatts;
  if (v.ratedWatts && total > v.ratedWatts * 0.95) {
    return `لأ. البيت عم يصرف ${arPower(v.loadWatts)}، ومع السخان بيصيرو ${arPower(total)}، وهيدا فوق قدرة الإنفيرتر. طفّي شي تقيل أول.`;
  }
  if ((v.pvWatts ?? 0) >= total) return "إي. الألواح لحالها مكفّية البيت والسخان.";
  if (v.gridOn && !discharging(v)) return "إي، كهربا الدولة موجودة وبتشيل الفرق. بس إذا قطعت، طفّي السخان.";
  if (!batteryWh || v.batteryPercent === undefined) return "ما بقدر أحسب هلق: معلومات البطارية ناقصة.";

  const percent = r0(v.batteryPercent);
  const perHour = r0(((total / EFFICIENCY - (v.pvWatts ?? 0)) / batteryWh) * 100);
  const cost = `كل ساعة والسخان شغّال، البطارية بتنزل حوالي ${perHour} بالمية`;
  return v.batteryPercent >= 50
    ? `فيك، بس رح يسحب من البطارية. هي على ${percent} بالمية، و${cost}.`
    : `الأحسن لأ. البطارية على ${percent} بالمية، و${cost}.`;
}

/** When the grid was there today. `today` is the day's record from the history. */
export function gridHours(today, gridNow) {
  if (!today || today.seenMinutes < 5) return "لسا ما عندي معلومات كفاية عن اليوم. عم سجّل من هلق.";
  const watched = `راقبت ${arDuration(today.seenMinutes)} من اليوم.`;
  if (!today.periods.length) return `اليوم ما إجت كهربا الدولة. ${watched}`;
  const shown = today.periods.slice(-6);
  const times = shown.map(([from, to], i) =>
    gridNow && i === shown.length - 1 ? `من ${from} ولهلق` : `من ${from} لـ${to}`,
  );
  return `اليوم كهربا الدولة إجت ${arDuration(today.gridMinutes)}: ${times.join("، ")}. ${watched}`;
}

const weekday = (day) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];

/**
 * The last seven days of production. Today counts only once the sun is down, so
 * a half-finished day is never called the weakest.
 */
export function week(days, { day: today, hour }) {
  const done = days.filter((d) => d.kwh !== undefined && (d.day !== today || hour >= 18)).slice(-7);
  if (!done.length) return "لسا ما عندي أيام كاملة مسجّلة. التقرير بيكبر يوم بعد يوم.";
  const total = done.reduce((sum, d) => sum + d.kwh, 0);
  const lines = [
    done.length === 1
      ? `${weekday(done[0].day)} الألواح أنتجت ${r1(total)} كيلو واط ساعة. بعد ما في غير يوم واحد مسجّل.`
      : `بآخر ${count(done.length, "يوم", "يومين", "أيام")} الألواح أنتجت ${r1(total)} كيلو واط ساعة، بمعدّل ${r1(total / done.length)} باليوم.`,
  ];
  if (done.length > 1) {
    const sorted = [...done].sort((a, b) => a.kwh - b.kwh);
    const best = sorted.at(-1);
    lines.push(`أحسن يوم ${weekday(best.day)} (${r1(best.kwh)})، وأضعف يوم ${weekday(sorted[0].day)} (${r1(sorted[0].kwh)}).`);
  }
  const watched = days.filter((d) => d.day !== today && d.seenMinutes >= 20 * 60).slice(-7);
  if (watched.length) {
    const grid = watched.reduce((sum, d) => sum + d.gridMinutes, 0) / watched.length;
    lines.push(`وكهربا الدولة إجت بمعدّل ${arDuration(grid)} باليوم.`);
  }
  return lines.join(" ");
}
