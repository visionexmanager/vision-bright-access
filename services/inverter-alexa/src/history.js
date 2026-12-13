// The last few days: when the grid was there and what the panels produced. One
// small JSON file, so a restart or a deploy does not forget. If it cannot be
// written, everything is still kept in memory.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { wallClock } from "./monitor.js";

const KEEP_DAYS = 8;
const MAX_GAP_MS = 10 * 60_000; // a longer hole is "not watched", not guessed
const MAX_AGE_MINUTES = 30;
// Before this hour the platform may still be reporting yesterday's total.
const ENERGY_FROM_HOUR = 6;

const STAMP = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/;
const asMs = (stamp) => Date.parse(`${stamp.replace(" ", "T")}Z`);

export class History {
  /** @param {{file?:string, timeZone?:string, now?:()=>number, log?:(event:object)=>void}} options */
  constructor({ file = "", timeZone = "Asia/Beirut", now = () => Date.now(), log = () => {} } = {}) {
    Object.assign(this, { file, timeZone, now, log });
    this.data = { days: {}, last: null };
    this.broken = false;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (saved?.days) this.data = saved;
    } catch {
      // Nothing saved yet.
    }
  }

  /** When the sample was taken, as wall-clock time where the inverter is. */
  #stamp({ readings, ageMinutes }) {
    const own = STAMP.exec(readings.sampledAt ?? "")?.[0];
    if (own) return own.replace("T", " ");
    const p = wallClock(this.now() - ageMinutes * 60_000, this.timeZone);
    return `${p.day} ${String(p.hour).padStart(2, "0")}:${p.minute}:${p.second}`;
  }

  /** @param {{readings:object, ageMinutes:number}} view */
  record(view) {
    if (view.ageMinutes >= MAX_AGE_MINUTES) return;
    const stamp = this.#stamp(view);
    const at = asMs(stamp);
    const last = this.data.last;
    if (last && at <= last.at) return; // the same sample again

    const name = stamp.slice(0, 10);
    const time = stamp.slice(11, 16);
    const day = (this.data.days[name] ??= { gridMinutes: 0, seenMinutes: 0, periods: [] });
    const { gridOn, energyTodayKwh } = view.readings;
    const follows = last && at - last.at <= MAX_GAP_MS && last.day === name;

    // The state seen last time is taken to have held until now.
    if (follows) {
      const minutes = (at - last.at) / 60_000;
      day.seenMinutes += minutes;
      if (last.gridOn) {
        day.gridMinutes += minutes;
        const open = day.periods.at(-1);
        if (open) open[1] = time;
      }
    }
    if (gridOn && !(follows && last.gridOn)) day.periods.push([time, time]);
    if (typeof energyTodayKwh === "number" && Number(time.slice(0, 2)) >= ENERGY_FROM_HOUR) {
      day.kwh = Math.max(day.kwh ?? 0, energyTodayKwh);
    }

    this.data.last = { at, day: name, gridOn: Boolean(gridOn) };
    for (const old of Object.keys(this.data.days).sort().slice(0, -KEEP_DAYS)) delete this.data.days[old];
    this.#save();
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
      renameSync(`${this.file}.tmp`, this.file);
      this.broken = false;
    } catch (error) {
      if (!this.broken) this.log({ event: "history_not_saved", code: error?.code ?? "unknown" });
      this.broken = true;
    }
  }

  /** @returns {{gridMinutes:number, seenMinutes:number, periods:string[][], kwh?:number}|undefined} */
  day(name) {
    return this.data.days[name];
  }

  /** Oldest first. */
  days() {
    return Object.keys(this.data.days).sort().map((name) => ({ day: name, ...this.data.days[name] }));
  }

  /** Whether the grid was there at a sample recent enough to still say so. */
  gridNow() {
    const last = this.data.last;
    if (!last?.gridOn) return false;
    const p = wallClock(this.now(), this.timeZone);
    return asMs(`${p.day} ${String(p.hour).padStart(2, "0")}:${p.minute}:${p.second}`) - last.at <= MAX_GAP_MS;
  }
}
