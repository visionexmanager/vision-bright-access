// Turns the platform's free-text reading titles into a few named values.
//
// Titles differ between inverter models and firmware ("Battery Capacity",
// "Battery SOC", "AC output active power" ...), and the exact titles of a given
// unit are only known once it has answered. Each field therefore lists several
// patterns; `npm run probe` prints the real titles so the lists can be tuned.

const num = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const parsed = Number.parseFloat(value.replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : null;
};

// kW readings are converted so everything downstream is in watts.
const toWatts = (value, unit) => (/^kw$/i.test(unit.trim()) ? value * 1000 : value);

const FIELDS = {
  batteryPercent: { match: [/battery.*(capacity|soc|level)/i, /^soc$/i], exclude: [/capacity\s*(ah|wh)/i] },
  batteryVolts: { match: [/^battery\s*voltage/i, /^bat.*voltage/i], exclude: [/bus|scc|pv/i] },
  chargeAmps: { match: [/battery.*charg.*current/i], exclude: [/max|setting|set\b/i] },
  dischargeAmps: { match: [/battery.*discharg.*current/i], exclude: [/max|setting|set\b/i] },
  loadWatts: {
    match: [/output.*active.*power/i, /^load\s*power/i, /^ac\s*output\s*power/i, /^output\s*power/i],
    exclude: [/apparent|va\b|rating|rated/i],
  },
  loadPercent: { match: [/load\s*(percent|percentage|rate|%)/i, /output\s*load/i], exclude: [] },
  gridVolts: { match: [/^(grid|ac\s*input|mains|utility)\s*voltage/i, /^ac\s*input\s*voltage/i], exclude: [/bus|rating/i] },
  temperature: { match: [/(inverter|heat\s*sink|radiator).*temp/i], exclude: [] },
  mode: { match: [/(work|working|operating|machine)\s*(mode|state|status)/i, /^mode$/i], exclude: [] },
};

// Solar power is the sum of every panel input the unit reports.
const PV_POWER = { match: [/^pv\d*.*(input|charging)?.*power/i, /pv.*power/i], exclude: [/apparent|rating|rated|max/i] };

const matches = (title, spec) => spec.match.some((p) => p.test(title)) && !spec.exclude.some((p) => p.test(title));

/** @param {{title:string,value:unknown,unit:string}[]} rows */
export function interpret(rows) {
  const out = {};
  for (const [key, spec] of Object.entries(FIELDS)) {
    const row = rows.find((r) => matches(r.title, spec) && (key === "mode" || num(r.value) !== null));
    if (!row) continue;
    out[key] = key === "mode" ? String(row.value) : toWatts(num(row.value), row.unit);
  }
  const pv = rows.filter((r) => matches(r.title, PV_POWER) && num(r.value) !== null);
  if (pv.length) out.pvWatts = pv.reduce((sum, r) => sum + toWatts(num(r.value), r.unit), 0);

  if (out.gridVolts !== undefined) out.gridOn = out.gridVolts >= 80;
  if (out.chargeAmps !== undefined || out.dischargeAmps !== undefined) {
    const charge = out.chargeAmps ?? 0;
    const discharge = out.dischargeAmps ?? 0;
    out.batteryState = charge > 0.5 ? "charging" : discharge > 0.5 ? "discharging" : "idle";
  }
  return out;
}

/** Titles and units only: safe to print, never values or serial numbers. */
export const describeTitles = (rows) => rows.map((r) => (r.unit ? `${r.title} [${r.unit}]` : r.title));
