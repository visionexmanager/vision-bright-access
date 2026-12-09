// The battery percentage the inverter reports is its own guess from the voltage,
// and on a lithium bank without a data cable to the BMS it sticks at 100. So the
// percentage is counted here instead: what flows in and out of the battery, as
// a share of the bank's size, tied to the BMS whenever the owner sends its
// number (/bms 93). Until that first number arrives the inverter's value is left
// alone, because starting from a wrong 100 would only repeat the mistake.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

const MAX_GAP_MS = 10 * 60_000; // a longer hole is not integrated, it is not guessed
// Charging loses a little as heat inside the cells; discharging is already net.
const CHARGE_EFFICIENCY = 0.97;

const STAMP = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)/;
/** A "2026-12-07 14:05:32" stamp as milliseconds on an arbitrary but fixed scale. */
const stampMs = (stamp) => {
  const m = STAMP.exec(stamp ?? "");
  return m ? Date.parse(`${m[1]}T${m[2]}Z`) : null;
};
const clamp = (n) => Math.min(100, Math.max(0, n));
const tenth = (n) => Math.round(n * 10) / 10;

/** Watts into (+) or out of (-) the battery, or null when the sample cannot say. */
function netWatts(r) {
  const { batteryVolts: volts, chargeAmps: charge, dischargeAmps: discharge } = r;
  if (!(volts > 0) || charge === undefined || discharge === undefined) return null;
  return volts * (charge * CHARGE_EFFICIENCY - discharge);
}

export class BatteryEstimator {
  /** @param {{file?:string, batteryWh?:number, now?:()=>number, log?:(event:object)=>void}} options */
  constructor({ file = "", batteryWh = 0, now = () => Date.now(), log = () => {} } = {}) {
    Object.assign(this, { file, batteryWh, now, log });
    this.data = { percent: null, at: null, watts: null, syncedAt: null };
    this.broken = false;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (typeof saved?.percent === "number") this.data = { ...this.data, ...saved };
    } catch {
      // Nothing saved yet.
    }
  }

  get enabled() {
    return this.batteryWh > 0;
  }

  get calibrated() {
    return this.enabled && typeof this.data.percent === "number";
  }

  /**
   * Replaces the battery percentage in `readings` with the counted one and keeps
   * the inverter's own value beside it. Once per new sample.
   */
  apply(readings) {
    if (!this.calibrated) return readings;
    const at = stampMs(readings.sampledAt) ?? this.now();
    const watts = netWatts(readings);
    const { data } = this;
    if (data.at === null || at > data.at) {
      const gap = data.at === null ? Infinity : at - data.at;
      if (gap <= MAX_GAP_MS && watts !== null && data.watts !== null) {
        const average = (watts + data.watts) / 2;
        data.percent = clamp(data.percent + ((average * gap) / 3_600_000 / this.batteryWh) * 100);
      }
      // A sample that cannot say keeps the last known flow, as the gap rule allows.
      if (watts !== null) data.watts = watts;
      data.at = at;
      this.#save();
    }
    readings.inverterBatteryPercent = readings.batteryPercent;
    readings.batteryPercent = tenth(data.percent);
    readings.batteryEstimated = true;
    return readings;
  }

  /** The owner read the BMS: what it says is now the truth. */
  calibrate(percent) {
    const before = this.calibrated ? tenth(this.data.percent) : null;
    this.data.percent = clamp(percent);
    this.data.syncedAt = this.now();
    this.#save();
    return { before, after: tenth(this.data.percent) };
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
      renameSync(`${this.file}.tmp`, this.file);
      this.broken = false;
    } catch (error) {
      if (!this.broken) this.log({ event: "battery_not_saved", code: error?.code ?? "unknown" });
      this.broken = true;
    }
  }
}
