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
    exclude: [/apparent|va\b|rating|rated|no[mn]i[mn]al/i],
  },
  // The inverter's own limit; the platform spells it "Nonimal".
  ratedWatts: { match: [/^(no[mn]i[mn]al|rated)\s*output\s*active\s*power/i], exclude: [] },
  loadPercent: { match: [/load\s*(percent|percentage|rate|%)/i, /output\s*load/i], exclude: [] },
  pvVolts: { match: [/^pv\d*\s*(input\s*)?voltage/i], exclude: [/max|min|rated|nominal/i] },
  outputVolts: { match: [/^(ac\s*)?output\s*voltage/i], exclude: [/rating|rated|nominal|setting/i] },
  gridVolts: { match: [/^(grid|ac\s*input|mains|utility)\s*voltage/i, /^ac\s*input\s*voltage/i], exclude: [/bus|rating/i] },
  temperature: { match: [/(inverter|heat\s*sink|radiator).*temp/i], exclude: [] },
  mode: { match: [/(work|working|operating|machine)\s*(mode|state|status)/i, /^mode$/i], exclude: [] },
  outputPriority: { match: [/^output\s*source\s*priority/i], exclude: [] },
  // When the collector took the sample, not when it was asked for.
  sampledAt: { match: [/^timestamp$/i], exclude: [] },
};

const TEXT_FIELDS = new Set(["mode", "outputPriority", "sampledAt"]);

// Solar power is the sum of every panel input the unit reports. A "total" row,
// when there is one, already is that sum; a "charging power" row beside the input
// rows is the same energy again. Neither may be added twice.
const PV_TOTAL = /^(total\s*pv|pv\s*total).*power/i;
const PV_INPUT = /^pv\d*\s*(input\s*)?power/i;
const PV_POWER = { match: [/^pv\d*.*(input|charging)?.*power/i, /pv.*power/i], exclude: [/apparent|rating|rated|max/i] };

const matches = (title, spec) => spec.match.some((p) => p.test(title)) && !spec.exclude.some((p) => p.test(title));

const pvNumber = (title) => /pv\s*(\d*)/i.exec(title)?.[1] ?? "";

function pvRows(rows) {
  const all = rows.filter((r) => matches(r.title, PV_POWER) && num(r.value) !== null);
  const total = all.find((r) => PV_TOTAL.test(r.title));
  if (total) return [total];
  const inputs = all.filter((r) => PV_INPUT.test(r.title));
  return inputs.length ? inputs : all;
}

// Direct current on the panel side. The platform reports volts and watts for each
// input but no current, so it is calculated; unknown if any producing input has
// no voltage.
function pvAmps(rows, power) {
  let amps = 0;
  for (const p of power) {
    const watts = toWatts(num(p.value), p.unit);
    if (watts <= 5) continue;
    const volts = num(
      rows.find((r) => matches(r.title, FIELDS.pvVolts) && pvNumber(r.title) === pvNumber(p.title))?.value,
    );
    if (volts === null || volts < 20) return null;
    amps += watts / volts;
  }
  return amps;
}

function batteryState({ chargeAmps, dischargeAmps }) {
  if (chargeAmps === undefined && dischargeAmps === undefined) return undefined;
  return (chargeAmps ?? 0) > 0.5 ? "charging" : (dischargeAmps ?? 0) > 0.5 ? "discharging" : "idle";
}

/** @param {{title:string,value:unknown,unit:string}[]} rows */
export function interpret(rows) {
  const out = {};
  for (const [key, spec] of Object.entries(FIELDS)) {
    const text = TEXT_FIELDS.has(key);
    const row = rows.find((r) => matches(r.title, spec) && (text || num(r.value) !== null));
    if (!row) continue;
    out[key] = text ? String(row.value) : toWatts(num(row.value), row.unit);
  }
  const pv = pvRows(rows);
  if (pv.length) {
    out.pvWatts = pv.reduce((sum, r) => sum + toWatts(num(r.value), r.unit), 0);
    const amps = pvAmps(rows, pv);
    if (amps !== null) out.pvAmps = amps;
    if (pv.length > 1) delete out.pvVolts; // each input has its own voltage
  }

  // Some replies give the load only as a share of the inverter's capacity.
  if (out.loadWatts === undefined && out.loadPercent !== undefined && out.ratedWatts !== undefined) {
    out.loadWatts = Math.round((out.loadPercent * out.ratedWatts) / 100);
  }

  if (out.gridVolts !== undefined) out.gridOn = out.gridVolts >= 80;
  const state = batteryState(out);
  if (state) out.batteryState = state;
  return out;
}

/**
 * Several inverters on one installation: power and current add up, everything
 * else (battery, grid, voltages) is shared and taken from the first that has it.
 */
export function combine(list) {
  if (list.length === 1) return list[0];
  const out = {};
  for (const readings of list) {
    for (const [key, value] of Object.entries(readings)) out[key] ??= value;
  }
  const values = (key) => list.map((r) => r[key]).filter((v) => v !== undefined);
  const sum = (items) => items.reduce((a, b) => a + b, 0);
  for (const key of ["pvWatts", "pvAmps", "loadWatts", "ratedWatts", "chargeAmps", "dischargeAmps"]) {
    if (values(key).length) out[key] = sum(values(key));
  }
  if (values("loadPercent").length) out.loadPercent = sum(values("loadPercent")) / values("loadPercent").length;
  if (list.some((r) => r.pvWatts > 5 && r.pvAmps === undefined)) delete out.pvAmps;
  delete out.pvVolts; // each inverter has its own panel string
  // The oldest, and none at all if one of them is undated: a total is only as fresh as its parts.
  if (values("sampledAt").length === list.length) out.sampledAt = values("sampledAt").sort()[0];
  else delete out.sampledAt;
  const state = batteryState(out);
  if (state) out.batteryState = state;
  return out;
}

/** Titles and units only: safe to print, never values or serial numbers. */
export const describeTitles = (rows) => rows.map((r) => (r.unit ? `${r.title} [${r.unit}]` : r.title));
