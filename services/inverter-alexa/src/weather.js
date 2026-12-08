// The weather where the panels are (Open-Meteo, free, no key), what the panels
// are likely to give under it, and what that leaves for heavy loads. Every
// number about production is an estimate and is said as one. Lebanese Arabic.
import { arPower } from "./insights.js";
import { heldBack } from "./speech.js";

const API = "https://api.open-meteo.com/v1/forecast";
const FRESH_MS = 30 * 60_000;
const USABLE_MS = 3 * 60 * 60_000;
const TIMEOUT_MS = 10_000;
const PERFORMANCE = 0.8; // dust, wiring and inverter losses
const HEAT_LOSS_PER_DEGREE = 0.004; // above a 25 degree panel
const DEFAULT_HEAVY_WATTS = 1500;
const HOUSE_BASE_WATTS = 400;
const INVERTER_MARGIN = 0.95;

const r0 = (n) => Math.round(n);

/** What panels of `panelWatts` give under this much sun on their face. */
export function panelOutput(panelWatts, irradiance, airTemperature = 20) {
  const panelTemperature = airTemperature + irradiance * 0.03;
  const heat = 1 - HEAT_LOSS_PER_DEGREE * Math.max(panelTemperature - 25, 0);
  return Math.max((panelWatts * irradiance * PERFORMANCE * heat) / 1000, 0);
}

/** "33.9,35.5" as two numbers, or null. */
export function parseLocation(text) {
  const parts = /^\s*(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text ?? "");
  if (!parts) return null;
  const [latitude, longitude] = [Number(parts[1]), Number(parts[2])];
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
}

function shape(body, panelWatts) {
  const { current, hourly, daily } = body ?? {};
  if (!current || !Array.isArray(hourly?.time) || !Array.isArray(daily?.time)) throw new Error("Invalid weather data");
  const watts = (irradiance, temperature) =>
    panelWatts && Number.isFinite(irradiance) ? panelOutput(panelWatts, irradiance, temperature) : undefined;
  // Each hourly figure is the average of the hour that ENDS at its time.
  const hours = hourly.time.map((time, i) => ({
    day: time.slice(0, 10),
    from: (Number(time.slice(11, 13)) + 23) % 24,
    watts: watts(hourly.global_tilted_irradiance?.[i], hourly.temperature_2m?.[i]),
  }));
  return {
    now: {
      temperature: current.temperature_2m,
      code: current.weather_code,
      watts: watts(current.global_tilted_irradiance, current.temperature_2m),
    },
    hours,
    days: daily.time.map((day, i) => {
      const own = hours.filter((h) => h.day === day && h.watts !== undefined);
      return {
        day,
        code: daily.weather_code?.[i],
        max: daily.temperature_2m_max?.[i],
        min: daily.temperature_2m_min?.[i],
        rain: daily.precipitation_probability_max?.[i],
        kwh: own.length ? own.reduce((sum, h) => sum + h.watts, 0) / 1000 : undefined,
      };
    }),
  };
}

export class Weather {
  /**
   * @param {{latitude:number, longitude:number, panelWatts?:number, tilt?:number, azimuth?:number,
   *          timeZone?:string, now?:()=>number, fetchImpl?:typeof fetch}} options
   *   azimuth: 0 is south, -90 east, 90 west.
   */
  constructor({
    latitude, longitude, panelWatts = 0, tilt = 30, azimuth = 0,
    timeZone = "Asia/Beirut", now = () => Date.now(), fetchImpl = fetch,
  }) {
    Object.assign(this, { panelWatts, now, fetchImpl });
    // One decimal is about ten kilometres: enough for weather, and it does not
    // tell the weather service which house is asking.
    this.url =
      `${API}?latitude=${latitude.toFixed(1)}&longitude=${longitude.toFixed(1)}&tilt=${tilt}&azimuth=${azimuth}` +
      `&timezone=${encodeURIComponent(timeZone)}&forecast_days=3` +
      "&current=temperature_2m,weather_code,global_tilted_irradiance" +
      "&hourly=global_tilted_irradiance,temperature_2m" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max";
    this.cache = null;
  }

  /** The forecast, or null when there is none fresh enough to trust. */
  async get() {
    if (this.cache && this.now() - this.cache.at < FRESH_MS) return this.cache.sky;
    try {
      const response = await this.fetchImpl(this.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.cache = { at: this.now(), sky: shape(await response.json(), this.panelWatts) };
      return this.cache.sky;
    } catch {
      // The URL holds the location, so nothing about the failure is passed on.
      return this.cache && this.now() - this.cache.at < USABLE_MS ? this.cache.sky : null;
    }
  }
}

const SKIES = [
  [[0], "صحو"],
  [[1, 2], "غيم خفيف"],
  [[3], "مغيّم"],
  [[45, 48], "ضباب"],
  [[51, 53, 55, 56, 57], "رذاذ"],
  [[61, 63, 65, 66, 67], "مطر"],
  [[71, 73, 75, 77, 85, 86], "تلج"],
  [[80, 81, 82], "زخات مطر"],
  [[95, 96, 99], "عواصف رعدية"],
];
export const skyName = (code) => SKIES.find(([codes]) => codes.includes(code))?.[1] ?? "طقس غير معروف";

const clockHour = (h) => {
  const twelve = h % 12 || 12;
  return `${twelve} ${h < 12 ? "الصبح" : h < 16 ? "الضهر" : "المسا"}`;
};
const span = (hours) => `من ${clockHour(hours[0].from)} لـ${clockHour(hours.at(-1).from + 1)}`;

/** The longest unbroken stretch of hours giving at least `watts`. */
function window(sky, day, watts, fromHour = 0) {
  let best = [];
  let run = [];
  for (const hour of sky.hours) {
    if (hour.day === day && hour.from >= fromHour && hour.watts >= watts) {
      run.push(hour);
      if (run.length > best.length) best = run;
    } else {
      run = [];
    }
  }
  return best;
}

const today = (sky, day) => sky.days.find((d) => d.day === day);
const tomorrow = (sky, day) => sky.days.find((d) => d.day > day);
const kwhText = (kwh) => `حوالي ${r0(kwh)} كيلو واط ساعة`;

function dayLine(label, d) {
  const parts = [`${label}: ${skyName(d.code)}`];
  if (Number.isFinite(d.min) && Number.isFinite(d.max)) parts.push(`من ${r0(d.min)} لـ${r0(d.max)} درجة`);
  if (Number.isFinite(d.rain)) parts.push(`احتمال المطر ${r0(d.rain)} بالمية`);
  return `${parts.join("، ")}.${d.kwh !== undefined ? ` تقدير الألواح: ${kwhText(d.kwh)}.` : ""}`;
}

/** What to do about tomorrow, or "" when it looks like today. */
export function advice(sky, day) {
  const now = today(sky, day)?.kwh;
  const next = tomorrow(sky, day)?.kwh;
  if (!now || next === undefined) return "";
  if (next < now * 0.65) return "نصيحتي: بكرا الإنتاج أضعف. الغسيل والأشيا التقيلة اعملها اليوم، ووفّر بالبطارية الليلة.";
  if (next > now * 1.5) return "نصيحتي: بكرا أحسن بكتير. الأشيا التقيلة يلي فيها تنطر، خلّيها لبكرا.";
  return "";
}

const NO_SKY = "ما قدرت جيب الطقس هلق. جرّب بعد شوي.";
export const NOT_SET = "الطقس مش مضبوط بعد: ناقص مكان الألواح.";

/** The whole forecast, one thought per line for a screen reader. */
export function forecast(sky, { day }) {
  if (!sky) return NO_SKY;
  const lines = [`الطقس هلق: ${skyName(sky.now.code)}، ${r0(sky.now.temperature)} درجة.`];
  const labels = ["اليوم", "بكرا", "بعد بكرا"];
  sky.days.filter((d) => d.day >= day).slice(0, 3).forEach((d, i) => lines.push(dayLine(labels[i], d)));
  if (!today(sky, day) || today(sky, day).kwh === undefined) lines.push("لتقدير إنتاج الألواح ناقصني قدرتها بالواط.");
  const tip = advice(sky, day);
  if (tip) lines.push(tip);
  return lines.join("\n");
}

/** The short line added to the morning report. */
export function morningSky(sky, { day }) {
  const d = sky && today(sky, day);
  if (!d) return "";
  const strong = d.kwh !== undefined ? window(sky, day, Math.max(...sky.hours.filter((h) => h.day === day).map((h) => h.watts ?? 0)) * 0.7) : [];
  return [
    dayLine("طقس اليوم", d),
    strong.length ? `أقوى وقت ${span(strong)}.` : "",
    advice(sky, day),
  ].filter(Boolean).join(" ");
}

/** The short line added to the evening summary. */
export function eveningSky(sky, { day }) {
  const d = sky && tomorrow(sky, day);
  return d ? dayLine("بكرا", d) : "";
}

/**
 * How much more can be switched on now, and when the panels alone would carry a
 * heavy load today or tomorrow.
 */
export function headroom(v, sky, { heaterWatts = 0 } = {}, { day, hour }) {
  if (v.pvWatts === undefined || v.loadWatts === undefined) return "ما لقيت الإنتاج أو الاستهلاك بمعلومات الإنفيرتر.";
  const lines = [`الألواح عم تعطي ${arPower(v.pvWatts)}، والبيت عم يصرف ${arPower(v.loadWatts)}.`];

  // With a full battery the reading is only what is being used, so the weather
  // says what the panels could give.
  let available = v.pvWatts;
  if (heldBack(v) && sky?.now.watts > v.pvWatts) {
    available = sky.now.watts;
    lines.push(`البطارية شبه مليانة، وحسب الطقس الألواح فيها تعطي تقريباً ${arPower(available)}.`);
  }
  let spare = available - v.loadWatts;
  if ((v.dischargeAmps ?? 0) > 2) spare = Math.min(spare, 0);
  if (v.ratedWatts) spare = Math.min(spare, v.ratedWatts * INVERTER_MARGIN - v.loadWatts);

  lines.push(
    spare >= 200
      ? `فيك تزيد حوالي ${arPower(spare)}، يعني ${Math.round((spare / (v.outputVolts >= 180 ? v.outputVolts : 220)) * 10) / 10} أمبير.`
      : "ما في فايض هلق: لا تشغّل شي تقيل على الشمس.",
  );
  if (heaterWatts) lines.push(spare >= heaterWatts ? "السخان بيمشي على الشمس." : "السخان هلق أكبر من الفايض.");

  const heavy = heaterWatts || DEFAULT_HEAVY_WATTS;
  const name = heaterWatts ? "السخان" : "شي تقيل";
  const forName = heaterWatts ? "للسخان" : "لشي تقيل";
  if (sky?.hours.some((h) => h.watts !== undefined)) {
    const left = window(sky, day, heavy + HOUSE_BASE_WATTS, hour);
    if (left.length) lines.push(`أحسن وقت ${forName} اليوم: ${span(left)}.`);
    else {
      const next = tomorrow(sky, day);
      const later = next ? window(sky, next.day, heavy + HOUSE_BASE_WATTS) : [];
      lines.push(
        later.length
          ? `اليوم ما بقي ساعة بتكفّي ${name}. بكرا: ${span(later)}.`
          : `اليوم وبكرا ما في ساعة الألواح لحالها بتكفّي ${name}.`,
      );
    }
  }
  return lines.join("\n");
}
