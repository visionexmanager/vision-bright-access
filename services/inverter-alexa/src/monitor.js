// Keeps the latest readings in memory so a spoken question is answered from one
// cheap request, well inside Alexa's eight-second limit.
import { combine, interpret } from "./readings.js";

const DEVICE_TTL_MS = 60 * 60 * 1000;
// The platform's status code for a device that is not reporting.
const OFFLINE = 1;
const READING_TTL_MS = 45 * 1000;
const STALE_LIMIT_MS = 10 * 60 * 1000;

export class Monitor {
  /**
   * @param {{client:{listDevices:Function,lastData:Function}, serial?:string, now?:()=>number}} options
   *   serial picks one inverter; default is every online one, added together.
   */
  constructor({ client, serial = "", now = () => Date.now() }) {
    this.client = client;
    this.serial = serial;
    this.now = now;
    this.devices = null;
    this.devicesAt = 0;
    this.cache = null;
    this.inflight = null;
  }

  async #devices() {
    if (this.devices && this.now() - this.devicesAt < DEVICE_TTL_MS) return this.devices;
    const all = await this.client.listDevices();
    let chosen;
    if (this.serial) {
      chosen = all.filter((d) => d.sn === this.serial).slice(0, 1);
    } else {
      // Keyed so that an inverter listed twice is not added twice.
      const online = all.filter((d) => d.devcode > 0 && d.status !== OFFLINE);
      const real = [...new Map(online.map((d) => [`${d.sn}/${d.devaddr}`, d])).values()];
      chosen = real.length ? real : all.slice(0, 1);
    }
    if (!chosen.length) throw new Error(this.serial ? "Configured inverter serial not found" : "No inverter found on the account");
    this.devices = chosen;
    this.devicesAt = this.now();
    return chosen;
  }

  /** Call once at start-up so the first spoken question is not the slow one. */
  async warm() {
    await this.current();
  }

  /** @returns {Promise<{readings:object, rows:object[], answered:number, ageMinutes:number}>} */
  async current() {
    if (this.cache && this.now() - this.cache.at < READING_TTL_MS) return this.#view(this.cache);
    this.inflight ??= this.#refresh().finally(() => {
      this.inflight = null;
    });
    try {
      return this.#view(await this.inflight);
    } catch (error) {
      // A brief outage should not silence the speaker: serve a recent reading, marked as old.
      if (this.cache && this.now() - this.cache.at < STALE_LIMIT_MS) return this.#view(this.cache);
      throw error;
    }
  }

  async #refresh() {
    const devices = await this.#devices();
    const [results, energyToday] = await Promise.all([
      Promise.allSettled(devices.map((d) => this.client.lastData(d))),
      // Extra information: its failure must not cost the live readings.
      Promise.resolve(this.client.energyToday?.(devices)).catch(() => null),
    ]);
    // A refusal (it carries a platform code) marks an entry that is not an
    // inverter. Anything else is an outage, and a partial total would be wrong.
    const failures = results.filter((r) => r.status === "rejected").map((r) => r.reason);
    const outage = failures.find((e) => e?.code == null);
    if (outage) throw outage;
    const answered = results.filter((r) => r.status === "fulfilled" && r.value.length).map((r) => r.value);
    if (!answered.length && failures.length) throw failures[0];
    const readings = combine(answered.length ? answered.map(interpret) : [{}]);
    if (typeof energyToday === "number") readings.energyTodayKwh = energyToday;
    this.cache = { at: this.now(), rows: answered[0] ?? [], readings, answered: answered.length };
    return this.cache;
  }

  #view(entry) {
    return {
      readings: entry.readings,
      rows: entry.rows,
      answered: entry.answered,
      ageMinutes: Math.floor((this.now() - entry.at) / 60_000),
    };
  }
}
