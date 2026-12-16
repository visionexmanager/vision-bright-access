// The washing machines and the dishwasher, each on its own smart plug. The
// owner switches any of them from their chat. With automatic cut-off on, they
// all go off together while the battery is paying for a heavy load: after the
// water heaters and before the heavy-load switch (load-switch.js).
//
// A plug cannot be asked whether its machine was running, so the load is read
// again: if it did not drop, nothing was running and the plugs go straight back
// on. A plug the owner switched off from the chat is never touched. One switched
// off by hand or from another app is not seen.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { arPower } from "./insights.js";
import { drain, hoursNow, room, shortage } from "./load-switch.js";
import { heldBack } from "./speech.js";

const SHED_MINUTES = 4; // after the heaters' 3, before the heavy-load switch's 6
const VERIFY_MINUTES = 6;
const READY_MINUTES = 10;
const MIN_OFF_MINUTES = 20; // doubled after each further cut the same day
const MAX_OFF_MINUTES = 80;
const MAX_CUTS_A_DAY = 4;
const DROP_WATTS = 300; // less of a drop than this and nothing was running
const WASH_SURPLUS_WATTS = 2000; // a machine heating its water
const FAIL_PAUSE_MINUTES = 10;
const IDLE_PAUSE_MINUTES = 20; // after a cut that dropped nothing
const MAX_AGE_MINUTES = 10;
const MINUTE = 60_000;

export const PLUG_NAMES = { 1: "غسالة فيستل", 2: "غسالة ناشيونال", 3: "الجلاية" };

const names = (plugs) => plugs.map((plug) => plug.name).join("، ");

export class Plugs {
  /**
   * @param {{plugs?:{id:number, name?:string, command?:(action:"on"|"off")=>Promise<boolean>}[],
   *          hours?:number[]|Function, file?:string, log?:(event:object)=>void}} [options]
   */
  constructor({ plugs = [], hours = [8, 17], file = "", log = () => {} } = {}) {
    this.list = plugs.filter((p) => p.command).map((p) => ({ ...p, name: p.name ?? PLUG_NAMES[p.id] }));
    Object.assign(this, { hours, file, log });
    // `cut` is what this service switched off and still owes switching on; `ownerOff` is not its business.
    this.data = { auto: false, cut: null, ownerOff: [], day: "", cuts: 0, washDay: "" };
    this.timers = {};
    this.pausedUntil = 0;
    this.tried = false; // nothing dropped: not sent again until this shortage is over
    this.yielding = false; // the heavy-load switch waits while the plugs may still help
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (typeof saved?.auto === "boolean") this.data = { ...this.data, ...saved };
    } catch {
      // Nothing saved yet.
    }
  }

  get configured() {
    return this.list.length > 0;
  }

  get active() {
    return this.configured && this.data.auto;
  }

  plug(id) {
    return this.list.find((p) => p.id === id) ?? null;
  }

  /** The plugs this service switched off and has not switched back on. */
  get off() {
    return this.list.filter((p) => this.data.cut?.ids.includes(p.id));
  }

  describe() {
    if (!this.configured) return "الغسالات مش مضبوطة بعد.";
    const mine = this.off;
    const theirs = this.list.filter((p) => this.data.ownerOff.includes(p.id));
    return [
      `الفصل التلقائي للغسالات ${this.data.auto ? "شغّال" : "موقّف"}.`,
      mine.length ? `فاصلهم أنا: ${names(mine)}.` : "ما فاصل شي منهم.",
      theirs.length ? `مطفيين بأمر منك: ${names(theirs)}.` : "",
    ].filter(Boolean).join(" ");
  }

  setAuto(auto) {
    this.data.auto = auto;
    this.timers = {};
    this.tried = false;
    this.#save();
  }

  /** The owner's own button. Whatever they choose is theirs: nothing is owed after it. */
  async manual(id, action) {
    const plug = this.plug(id);
    if (!plug || !(await this.#send(plug, action))) return false;
    const data = this.data;
    data.ownerOff = data.ownerOff.filter((other) => other !== id);
    if (action === "off") data.ownerOff.push(id);
    this.#forget(id);
    this.#save();
    return true;
  }

  #forget(id) {
    const cut = this.data.cut;
    if (!cut) return;
    cut.ids = cut.ids.filter((other) => other !== id);
    if (!cut.ids.length) this.data.cut = null;
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "plugs_not_saved", code: error?.code ?? "unknown" });
    }
  }

  async #send(plug, action) {
    let ok = false;
    try {
      ok = await plug.command(action);
    } catch {
      // The command may hold a key: nothing about the failure is passed on.
    }
    this.log({ event: "plug", action, ok });
    return ok;
  }

  /** Each plug in turn; the ones that did not take the command. */
  async #sendAll(plugs, action) {
    const failed = [];
    for (const plug of plugs) if (!(await this.#send(plug, action))) failed.push(plug);
    return failed;
  }

  #held(key, condition, at, minutes) {
    if (!condition) {
      delete this.timers[key];
      return false;
    }
    this.timers[key] ??= at;
    return at - this.timers[key] >= minutes * MINUTE;
  }

  /** Switches back on what is in the cut; what refuses stays in it. */
  async #restore() {
    const failed = await this.#sendAll(this.off, "on");
    if (!failed.length) this.data.cut = null;
    else this.data.cut.ids = failed.map((p) => p.id);
    return failed;
  }

  /**
   * One look at the readings. `heatersFirst`: a water heater can still be shed.
   * `heavyOff`: the heavy-load switch is off, so nothing comes back yet.
   * @returns {Promise<{text:string, urgent:boolean}[]>} what the owner should be told
   */
  async step({ readings: r, ageMinutes }, { day, hour, at, heatersFirst = false, heavyOff = false }, sky) {
    const said = [];
    const say = (text, urgent = false) => said.push({ text, urgent });
    this.yielding = false;
    if (!this.configured || ageMinutes >= MAX_AGE_MINUTES || r.loadWatts === undefined) {
      this.timers = {}; // never act on old or missing readings
      return said;
    }
    const data = this.data;
    if (data.day !== day) Object.assign(data, { day, cuts: 0 });
    const { inHours } = hoursNow(this.hours, at, hour);

    // Once a day, whether or not the cut-off is on.
    const solar = heldBack(r) ? Math.max(r.pvWatts ?? 0, sky?.now?.watts ?? 0) : (r.pvWatts ?? 0);
    const spare = inHours && !data.cut && drain(r) <= 0 && solar - r.loadWatts >= WASH_SURPLUS_WATTS;
    if (this.#held("wash", spare, at, READY_MINUTES) && data.washDay !== day) {
      data.washDay = day;
      say("الشمس هلق بتكفّي لغسلة أو جلي.");
      this.#save();
    }

    if (!this.active) return said;

    const short = shortage(r) && !heatersFirst;
    if (!shortage(r)) this.tried = false;

    const cut = data.cut;
    // The platform lags, so the sample itself has to be from after the cut.
    if (cut && !cut.checked && at - cut.at >= VERIFY_MINUTES * MINUTE && at - ageMinutes * MINUTE > cut.at + MINUTE) {
      const drop = cut.before - r.loadWatts;
      if (drop >= DROP_WATTS) {
        Object.assign(cut, { checked: true, heavy: drop });
        say(
          `تأكدت: المصروف نزل من ${arPower(cut.before)} لـ${arPower(r.loadWatts)}. ` +
            (data.cuts >= MAX_CUTS_A_DAY
              ? `فصلتهم ${MAX_CUTS_A_DAY} مرات اليوم، فبتركهم مطفيين لبكرا. إذا بدك ياهم، شغّلهم إنت.`
              : "برجّع الغسالات لما الشمس تكفّي أو تجي الدولة."),
        );
      } else {
        this.tried = true;
        this.pausedUntil = at + IDLE_PAUSE_MINUTES * MINUTE;
        data.cuts -= 1;
        Object.assign(cut, { checked: true, heavy: 0 });
        const failed = await this.#restore();
        say(
          failed.length
            ? `ما كان في غسلة شغّالة، بس ما قدرت رجّع شغّل: ${names(failed)}. بجرّب بعدين.`
            : "ما كان في غسلة شغّالة (المصروف ما نزل)، فرجّعت شغّلت مفاتيحهم.",
        );
      }
    }

    const sheddable = this.list.filter((p) => !data.ownerOff.includes(p.id));
    if (this.#held("short", short && !data.cut && !this.tried && sheddable.length > 0 && at >= this.pausedUntil, at, SHED_MINUTES)) {
      delete this.timers.short;
      const failed = await this.#sendAll(sheddable, "off");
      const done = sheddable.filter((p) => !failed.includes(p));
      if (done.length) {
        data.cuts += 1;
        data.cut = { at, before: r.loadWatts, ids: done.map((p) => p.id), checked: false, heavy: 0 };
        say(`فصلت ${names(done)}: البيت عم يصرف ${arPower(r.loadWatts)} والبطارية عم تدفع الفرق.`, true);
      }
      if (failed.length) {
        this.pausedUntil = at + FAIL_PAUSE_MINUTES * MINUTE;
        say(`ما قدرت افصل ${names(failed)}. طفّيهم إنت.`, true);
      }
    }
    // Still worth waiting for: about to be sent, or sent and not yet checked.
    this.yielding = short && !this.tried && at >= this.pausedUntil && (data.cut ? !data.cut.checked : sheddable.length > 0);

    if (data.cut?.checked) {
      const wait = Math.min(MIN_OFF_MINUTES * 2 ** Math.max(data.cuts - 1, 0), MAX_OFF_MINUTES);
      const reason = heavyOff ? "" : room(r, sky, data.cut.heavy);
      const ready = Boolean(reason) && inHours && data.cuts < MAX_CUTS_A_DAY && at - data.cut.at >= wait * MINUTE;
      if (this.#held("ready", ready, at, READY_MINUTES)) {
        delete this.timers.ready;
        const back = this.off;
        const failed = await this.#restore();
        const done = back.filter((p) => !failed.includes(p));
        if (done.length) say(`رجّعت شغّلت ${names(done)}: ${reason}. إذا الغسلة ما كمّلت لحالها، شغّلها من الآلة.`);
        if (failed.length) say(`ما قدرت رجّع شغّل ${names(failed)}. بجرّب كمان مرة.`, true);
      }
    }

    this.#save();
    return said;
  }
}
