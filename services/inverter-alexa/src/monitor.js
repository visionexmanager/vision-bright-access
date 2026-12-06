// Keeps the latest readings in memory so a spoken question is answered from one
// cheap request, well inside Alexa's eight-second limit.
import { interpret } from "./readings.js";

const DEVICE_TTL_MS = 6 * 60 * 60 * 1000;
const READING_TTL_MS = 45 * 1000;
const STALE_LIMIT_MS = 10 * 60 * 1000;

export class Monitor {
  /**
   * @param {{client:{listDevices:Function,lastData:Function}, serial?:string, now?:()=>number}} options
   *   serial picks one inverter when the account has several; default is the first.
   */
  constructor({ client, serial = "", now = () => Date.now() }) {
    this.client = client;
    this.serial = serial;
    this.now = now;
    this.device = null;
    this.deviceAt = 0;
    this.cache = null;
    this.inflight = null;
  }

  async #device() {
    if (this.device && this.now() - this.deviceAt < DEVICE_TTL_MS) return this.device;
    const devices = await this.client.listDevices();
    const chosen = this.serial ? devices.find((d) => d.sn === this.serial) : devices[0];
    if (!chosen) throw new Error(this.serial ? "Configured inverter serial not found" : "No inverter found on the account");
    this.device = chosen;
    this.deviceAt = this.now();
    return chosen;
  }

  /** Call once at start-up so the first spoken question is not the slow one. */
  async warm() {
    await this.current();
  }

  /** @returns {Promise<{readings:object, rows:object[], ageMinutes:number}>} */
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
    const rows = await this.client.lastData(await this.#device());
    this.cache = { at: this.now(), rows, readings: interpret(rows) };
    return this.cache;
  }

  #view(entry) {
    return {
      readings: entry.readings,
      rows: entry.rows,
      ageMinutes: Math.floor((this.now() - entry.at) / 60_000),
    };
  }
}
