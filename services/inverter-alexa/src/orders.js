// The owner's typed orders (order-words.js): done at once, after a while, or when
// the grid comes or goes. One waiting order at a time; a new one replaces it.
//
// An order tied to the grid coming follows it: when the grid goes, what the
// order switched on is switched off, and it comes back with the grid (the
// washing machines carry on where they stopped). Its "after an hour" is an hour
// of grid. Six hours after the last step the order ends and its water heaters
// are switched off.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

const MINUTE = 60_000;
const WAIT_LIMIT_MS = 24 * 60 * MINUTE;
const WATCH_MS = 6 * 60 * MINUTE;
const LOOK_LIMIT_MS = 5 * MINUTE; // one look never counts for more grid time than this
const TRIES = 3;

const isNight = (hour) => hour >= 18 || hour < 6;
const isHeater = (key) => key.startsWith("heater");

/** What can be ordered, from what is set up: {key: {name, set(action)}}. */
export function houseDevices({ plugs, heaters, loadSwitch }) {
  const devices = {};
  for (const plug of plugs?.list ?? []) devices[`plug${plug.id}`] = { name: plug.name, set: (a) => plugs.manual(plug.id, a) };
  for (const heater of heaters?.list ?? []) {
    devices[`heater${heater.id}`] = { name: heater.name ?? `سخان ${heater.watts} واط`, set: (a) => heaters.manual(heater.id, a) };
  }
  if (loadSwitch?.configured) devices.main = { name: "المفتاح", set: (a) => loadSwitch.manual(a) };
  return devices;
}

const NAMES = {
  plug1: "غسالة فيستل", plug2: "غسالة ناشيونال", plug3: "الجلاية",
  heater1: "السخان الأخضر", heater2: "السخان الموف", main: "المفتاح",
};
const verb = (action) => (action === "on" ? "شغّل" : "طفّي");
const length = (m) => (m % 60 === 0 ? (m === 60 ? "ساعة" : m === 120 ? "ساعتين" : `${m / 60} ساعات`) : `${m} دقيقة`);
const sentence = (steps) =>
  steps.map((s) => `${s.after ? `بعد ${length(s.after)} ` : ""}${verb(s.action)} ${NAMES[s.device]}`).join("، وبعدها ");
const when = ({ trigger, night }) =>
  trigger === "gridOn" ? `لما تجي الدولة${night ? " بالليل" : ""}` : trigger === "gridOff" ? `لما تقطع الدولة${night ? " بالليل" : ""}` : "";

export class Orders {
  /**
   * @param {{devices?:Record<string,{name:string, set:(action:"on"|"off")=>Promise<boolean>}>,
   *          file?:string, log?:(event:object)=>void}} [options]
   */
  constructor({ devices = {}, file = "", log = () => {} } = {}) {
    Object.assign(this, { devices, file, log });
    this.order = null;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(saved?.order?.steps)) this.order = saved.order;
    } catch {
      // Nothing saved yet.
    }
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ order: this.order }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "orders_not_saved", code: error?.code ?? "unknown" });
    }
  }

  async #set(key, action) {
    let ok = false;
    try {
      ok = Boolean(await this.devices[key]?.set(action));
    } catch {
      // A command may hold a key: nothing about the failure is passed on.
    }
    this.log({ event: "order_step", action, ok });
    return ok;
  }

  describe() {
    const order = this.order;
    if (!order) return "ما في أوامر مستنية.";
    const left = order.steps.filter((s) => !s.done);
    if (!left.length) return `الأمر تنفّذ، وعم راقب الدولة: ${order.on.map((key) => NAMES[key]).join("، ")}.`;
    return `مستني: ${[when(order), sentence(left)].filter(Boolean).join(" ")}.`;
  }

  cancel() {
    if (!this.order) return "ما في أوامر لألغيها.";
    this.order = null;
    this.#save();
    return "لغيت الأمر. كل شي بيضل متل ما هو هلق، فإذا شي مطفي وبدك ياه، اكتبلي «شغّل» واسمه.";
  }

  /**
   * A new order from the owner.
   * @param {{trigger:"gridOn"|"gridOff"|null, night:boolean, steps:object[]}} asked
   * @param {{gridOn?:boolean}} grid  undefined when there is no current reading
   * @returns {Promise<string>} the answer
   */
  async give(asked, { gridOn }, { hour, at }) {
    const missing = [...new Set(asked.steps.map((s) => s.device).filter((key) => !this.devices[key]))];
    if (missing.length) return `ما نفّذت شي: ${missing.map((key) => NAMES[key]).join("، ")} لسا مش مربوط بالبوت.`;
    const together = asked.steps.some((a, i) =>
      asked.steps.slice(i + 1).some((b, j) =>
        a.action === "on" && b.action === "on" && isHeater(a.device) && isHeater(b.device) && a.device !== b.device &&
        asked.steps.slice(i + 1, i + j + 2).every((s) => !s.after)));
    if (together) return "ما نفّذت شي: السخانين ما بيشتغلوا سوا. حط وقت بيناتهن.";

    // At once, with nothing to wait for.
    if (!asked.trigger && asked.steps.every((s) => !s.after)) {
      const done = [];
      for (const { device, action } of asked.steps) {
        const ok = await this.#set(device, action);
        done.push(ok ? `بعتت أمر ${action === "on" ? "التشغيل" : "الطفي"} لـ${NAMES[device]}.` : `ما قدرت ${verb(action)} ${NAMES[device]}.`);
        this.#drop(device);
      }
      this.#save();
      return done.join("\n");
    }

    const replaced = this.order && this.order.steps.some((s) => !s.done);
    this.order = {
      trigger: asked.trigger,
      night: asked.night,
      steps: asked.steps.map((s) => ({ ...s, done: false, tries: 0 })),
      createdAt: at, startedAt: null, lastAt: at, gridMs: 0, lastStepAt: null, paused: false, on: [],
    };
    const lines = [`فهمت: ${[when(asked), sentence(asked.steps)].filter(Boolean).join(" ")}.`];
    if (replaced) lines.push("هيدا بيحل محل الأمر القديم.");

    // What is to be switched on later waits switched off.
    const seen = new Set();
    const held = [];
    const startsNow = this.#matches(gridOn, hour);
    for (const [index, step] of this.order.steps.entries()) {
      if (seen.has(step.device)) continue;
      seen.add(step.device);
      const immediate = startsNow && asked.steps.slice(0, index + 1).every((s) => !s.after);
      if (step.action === "on" && !immediate && (await this.#set(step.device, "off"))) held.push(NAMES[step.device]);
    }
    if (held.length) lines.push(`طفّيت هلق ${held.join("، ")} لحد وقتها.`);

    if (startsNow) {
      if (asked.trigger) lines.push(asked.trigger === "gridOn" ? "الدولة موجودة هلق، فببلّش." : "الدولة قاطعة هلق، فببلّش.");
      lines.push(...(await this.tick({ gridOn }, { hour, at })).map((m) => m.text));
    } else if (asked.trigger) {
      lines.push(gridOn === undefined ? "ما عندي قراءة حديثة هلق، فبستنى لترجع." : "ببعتلك خبر وقت نفّذ.");
    } else {
      this.order.startedAt = at;
      lines.push("ببعتلك خبر وقت نفّذ.");
    }
    this.#save();
    return lines.join("\n");
  }

  #matches(gridOn, hour, order = this.order) {
    if (!order.trigger) return true;
    return gridOn === (order.trigger === "gridOn") && (!order.night || isNight(hour));
  }

  /** The owner spoke about this device again: the waiting order no longer owns it. */
  #drop(device) {
    if (!this.order) return;
    this.order.steps = this.order.steps.filter((s) => s.done || s.device !== device);
    this.order.on = this.order.on.filter((key) => key !== device);
    if (!this.order.steps.some((s) => !s.done) && !this.order.on.length) this.order = null;
  }

  /**
   * One look, once a minute.
   * @returns {Promise<{text:string, urgent:boolean}[]>} what the owner should be told
   */
  async tick({ gridOn }, { hour, at }) {
    const order = this.order;
    if (!order) return [];
    const said = [];
    const say = (text, urgent = false) => said.push({ text, urgent });
    const onGrid = order.trigger === "gridOn";
    const passed = Math.min(Math.max(at - order.lastAt, 0), LOOK_LIMIT_MS);
    order.lastAt = at;

    if (order.startedAt === null) {
      if (this.#matches(gridOn, hour)) order.startedAt = at;
      else if (at - order.createdAt >= WAIT_LIMIT_MS) {
        say(`مرق يوم وما صار وقت الأمر، فلغيتو: ${sentence(order.steps)}.`);
        this.order = null;
        this.#save();
        return said;
      } else return said;
    } else if (onGrid && !order.paused && gridOn === true) order.gridMs += passed;

    // Follows the grid.
    if (onGrid && !order.paused && gridOn === false) {
      order.paused = true;
      const off = [];
      for (const key of order.on) if (await this.#set(key, "off")) off.push(NAMES[key]);
      const failed = order.on.filter((key) => !off.includes(NAMES[key]));
      if (off.length) say(`قطعت الدولة، فطفّيت ${off.join("، ")}. برجّع شغّل لما ترجع.`, true);
      if (failed.length) say(`قطعت الدولة وما قدرت اطفّي ${failed.map((key) => NAMES[key]).join("، ")}. طفّي إنت.`, true);
    } else if (order.paused && gridOn === true) {
      order.paused = false;
      const back = [];
      for (const key of order.on) if (await this.#set(key, "on")) back.push(NAMES[key]);
      if (back.length) say(`رجعت الدولة، فرجّعت شغّلت ${back.join("، ")}.`);
    }

    if (!order.paused) {
      const elapsed = onGrid ? order.gridMs : at - order.startedAt;
      let due = 0;
      for (const step of order.steps) {
        due += step.after * MINUTE;
        if (step.done) continue;
        if (elapsed < due) break;
        const { device, action } = step;
        if (await this.#set(device, action)) {
          step.done = true;
          order.lastStepAt = at;
          order.on = order.on.filter((key) => key !== device);
          if (action === "on") {
            // Never both heaters: switching one on switched the other off.
            if (isHeater(device)) order.on = order.on.filter((key) => !isHeater(key));
            order.on.push(device);
          }
          say(`${action === "on" ? "شغّلت" : "طفّيت"} ${NAMES[device]}.`);
        } else {
          step.tries += 1;
          if (step.tries < TRIES) break;
          step.done = true;
          order.lastStepAt = at;
          say(`ما قدرت ${verb(action)} ${NAMES[device]} بعد ${TRIES} محاولات. ${verb(action)} إنت.`, true);
        }
      }
    }

    if (order.steps.every((s) => s.done)) {
      if (!onGrid || !order.on.length) this.order = null;
      else if (at - order.lastStepAt >= WATCH_MS) {
        const off = [];
        for (const key of order.on.filter(isHeater)) if (await this.#set(key, "off")) off.push(NAMES[key]);
        if (off.length) say(`خلصت مهلة الأمر (6 ساعات)، فطفّيت ${off.join("، ")}.`);
        this.order = null;
      }
    }
    this.#save();
    return said;
  }
}
