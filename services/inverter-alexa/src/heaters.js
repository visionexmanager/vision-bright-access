// The water heaters. Each has its own switch behind the house switch, so the
// house stays on. Only ONE heater runs at a time, never both: with room in the
// sun for the big one the big one runs, with room for the small one only, the
// small one, and with room for neither, none.
//
// When the battery starts paying for the house the running heater goes off
// first, and only after that does the heavy-load switch (load-switch.js) get its
// turn. A heater is never switched on without the other being sent "off" first.
//
// Off until the owner turns it on from their chat. The first thing it does then
// is switch both heaters off, so it starts from a state it knows. A heater
// switched by hand afterwards is not seen.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { arPower } from "./insights.js";
import { drain, hoursNow } from "./load-switch.js";
import { heldBack } from "./speech.js";

const DRAIN_WATTS = 300; // out of the battery: a real shortage
const CALM_WATTS = 100; // less than this out of the battery is none
const SHED_MINUTES = 3; // shorter than the heavy-load switch: the heater goes first
const START_MINUTES = 10; // room for a bigger one must last
const STOP_MINUTES = 5; // the room for the running one is gone
const SETTLE_MINUTES = 5; // an action is looked at again before the next one
const MIN_OFF_MINUTES = 20; // after a shortage, doubled after each further one the same day
const MAX_OFF_MINUTES = 80;
const MAX_SHEDS_A_DAY = 6;
const UP_MARGIN = 1.1; // room needed to start a heater
const KEEP_MARGIN = 0.9; // room needed to go on running
const INVERTER_MARGIN = 0.95;
const RUNNING_SHARE = 0.6; // with less load than this the heater cannot be running
const CHANGE_SHARE = 0.4; // less of a change than this and the heater did not obey
const CHANGE_WATTS = 300;
const FAIL_PAUSE_MINUTES = 10;
const MAX_AGE_MINUTES = 10;
const TIMEOUT_MS = 10_000;
const MINUTE = 60_000;

const httpsUrl = (text) => (/^https:\/\/\S+$/.test(String(text ?? "").trim()) ? String(text).trim() : "");

/** A heater's switch driven by two secret links (an Alexa routine each), or undefined without both. */
export function urlCommand({ offUrl = "", onUrl = "", fetchImpl = fetch } = {}) {
  const urls = { off: httpsUrl(offUrl), on: httpsUrl(onUrl) };
  if (!urls.off || !urls.on) return undefined;
  return async (action) => {
    try {
      return (await fetchImpl(urls[action], { signal: AbortSignal.timeout(TIMEOUT_MS) })).ok;
    } catch {
      return false; // the link is the key to the switch: nothing about the failure is passed on
    }
  };
}

const name = (heater) => heater.name ?? `سخان ${heater.watts} واط`;

export class Heaters {
  /**
   * @param {{heaters?:{id:string|number, watts:number, command?:(action:"on"|"off")=>Promise<boolean>}[],
   *          hours?:number[]|Function, minBattery?:number, file?:string, log?:(event:object)=>void}} [options]
   */
  constructor({ heaters = [], hours = [8, 17], minBattery = 80, file = "", log = () => {} } = {}) {
    // Biggest first.
    this.list = heaters.filter((h) => h.watts > 0 && h.command).sort((a, b) => b.watts - a.watts);
    Object.assign(this, { hours, minBattery, file, log });
    // `running` is the heater this service switched on, by id; `sync` means both are to be sent "off" first.
    this.data = { auto: false, day: "", sheds: 0, lastShedAt: -Infinity, running: null, sync: false };
    this.timers = {};
    this.failed = {};
    this.pausedUntil = 0;
    this.pending = null;
    this.lastAt = -Infinity;
    /** True while the running heater can still be shed: the heavy-load switch waits for it. */
    this.yielding = false;
    /** Why it stands as it does, from the last look: said by the status button. */
    this.note = "";
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (typeof saved?.auto === "boolean") this.data = { ...this.data, ...saved };
      if (this.data.lastShedAt === null) this.data.lastShedAt = -Infinity;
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

  /** The heater this service has switched on, if any. */
  get running() {
    return this.list.find((h) => h.id === this.data.running) ?? null;
  }

  /** What the status button says: on or off, which heater runs, and why. */
  describe() {
    if (!this.configured) return "السخانات مش مضبوطة بعد.";
    if (!this.active) {
      return "إدارة السخانات موقّفة. ما رح طفّي ولا شغّل شي لحالي." +
        (this.running ? ` انتبه: ${name(this.running)} بعدو شغّال من أمر مني.` : "");
    }
    const running = this.running;
    const today = this.data.sheds ? ` فصلتهم ${this.data.sheds} مرات اليوم من أصل ${MAX_SHEDS_A_DAY}.` : "";
    return [
      "إدارة السخانات شغّالة.",
      running ? `${name(running)} شغّال بأمر مني.` : "ما في سخان شغّال بأمر مني.",
      this.note || "ما عندي قراءة حديثة، بستنى.",
    ].join(" ") + today;
  }

  #save() {
    if (!this.file) return;
    try {
      const { lastShedAt, ...rest } = this.data;
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ ...rest, lastShedAt: Number.isFinite(lastShedAt) ? lastShedAt : null }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      this.log({ event: "heaters_not_saved", code: error?.code ?? "unknown" });
    }
  }

  /** The owner's own order. Never both: the other is sent "off" before one is switched on. */
  async manual(id, action) {
    const heater = this.list.find((h) => h.id === id);
    if (!heater) return false;
    if (action === "on") {
      for (const other of this.list.filter((h) => h !== heater)) if (!(await this.#send(other, "off"))) return false;
    }
    if (!(await this.#send(heater, action))) return false;
    if (action === "on") Object.assign(this.data, { running: id, byOwner: true, sync: false });
    else if (this.data.running === id) this.data.running = null;
    this.pending = null;
    this.timers = {};
    this.lastAt = -Infinity;
    this.#save();
    return true;
  }

  /** Turning it on starts from a known state: the first look switches both heaters off. */
  setAuto(auto) {
    this.data.auto = auto;
    this.data.sync = auto;
    this.timers = {};
    this.#save();
  }

  /** Whether this has now held for `minutes` without a break. */
  #held(key, condition, at, minutes) {
    if (!condition) {
      delete this.timers[key];
      return false;
    }
    this.timers[key] ??= at;
    return at - this.timers[key] >= minutes * MINUTE;
  }

  async #send(heater, action) {
    let ok = false;
    try {
      ok = await heater.command(action);
    } catch {
      // The command may hold a key: nothing about the failure is passed on.
    }
    this.log({ event: "heater", action, ok });
    return ok;
  }

  /** The first time something fails it is said; the next ones, until it works, are not. */
  #failure(key, text, say, at) {
    this.pausedUntil = at + FAIL_PAUSE_MINUTES * MINUTE;
    if (this.failed[key]) return;
    this.failed[key] = true;
    say(text, true);
  }

  /**
   * One look at the readings.
   * `heavyOff` in the clock: the heavy-load switch is itself off, so no heater starts yet.
   * @returns {Promise<{text:string, urgent:boolean}[]>} what the owner should be told
   */
  async step({ readings: r, ageMinutes }, { day, hour, at, heavyOff = false, plugsOff = false }, sky) {
    const said = [];
    const say = (text, urgent = false) => said.push({ text, urgent });
    this.yielding = false;
    this.note = "";
    if (!this.active || ageMinutes >= MAX_AGE_MINUTES || r.loadWatts === undefined) {
      this.timers = {}; // never act on old or missing readings
      return said;
    }
    const data = this.data;
    if (data.day !== day) Object.assign(data, { day, sheds: 0, limitSaid: false });
    // The platform lags, so the sample itself has to be from after the action.
    const sampleAfter = (when) => at - ageMinutes * MINUTE > when + MINUTE;

    // What the last switching did to the load.
    const seen = this.pending;
    if (seen && at - seen.at >= SETTLE_MINUTES * MINUTE && sampleAfter(seen.at)) {
      this.pending = null;
      const change = (r.loadWatts - seen.before) * (seen.up ? 1 : -1);
      const obeyed = change >= Math.min(CHANGE_WATTS, seen.heater.watts * CHANGE_SHARE);
      say(
        seen.up
          ? obeyed
            ? `تأكدت: المصروف زاد من ${arPower(seen.before)} لـ${arPower(r.loadWatts)}، ${name(seen.heater)} اشتغل.`
            : `بعتت أمر تشغيل ${name(seen.heater)} بس المصروف ما زاد. يمكن ميّو سخنت كفاية.`
          : obeyed
            ? `تأكدت: المصروف نزل من ${arPower(seen.before)} لـ${arPower(r.loadWatts)}.`
            : `بعتت أمر طفي ${name(seen.heater)} بس المصروف ما نزل (${arPower(r.loadWatts)}). يمكن كان مطفي من حاله.`,
      );
    }

    // Both off first, so it is known where it stands.
    if (data.sync) {
      this.note = "لسا ما تأكدت إنو السخانين مطفيين، فما رح شغّل شي قبل.";
      if (at < this.pausedUntil) return said;
      const results = [];
      for (const heater of this.list) results.push(await this.#send(heater, "off"));
      if (results.every(Boolean)) {
        Object.assign(data, { sync: false, running: null });
        this.lastAt = at;
        this.failed.sync = false;
        this.note = "طفّيت السخانين، وبستنى القراءة الجاية لقرر.";
        say("طفّيت السخانين حتى ابدأ من حالة معروفة. من هلق بشغّل سخان واحد بس حسب الشمس، الكبير أو الصغير، ومش الاتنين سوا.");
      } else {
        this.#failure("sync", "ما قدرت اطفّي السخانين. شوف المفاتيح، وما رح شغّل شي قبل.", say, at);
      }
      this.#save();
      return said;
    }

    const running = this.running;
    const draining = !r.gridOn && drain(r) > DRAIN_WATTS;
    this.yielding = draining && running !== null && at >= this.pausedUntil;
    if (draining) this.note = `البطارية عم تدفع ${arPower(drain(r))}${running ? "، فالسخان رح يتفصل" : ""}.`;

    // The battery is paying: the running heater goes first.
    if (this.#held("shed", this.yielding, at, SHED_MINUTES)) {
      delete this.timers.shed;
      if (await this.#send(running, "off")) {
        Object.assign(data, { running: null, lastShedAt: at });
        data.sheds += 1;
        this.lastAt = at;
        this.pending = { at, before: r.loadWatts, up: false, heater: running };
        this.failed.shed = false;
        say(`فصلت ${name(running)}: البطارية عم تدفع ${arPower(drain(r))} والألواح عم تعطي ${arPower(r.pvWatts ?? 0)}.`, true);
      } else {
        this.#failure("shed", `ما قدرت افصل ${name(running)}. طفّيه إنت.`, say, at);
      }
      this.#save();
      return said;
    }

    if (!draining) await this.#choose({ r, sky, at, hour, heavyOff, plugsOff, running, say, sampleAfter });
    if (draining) {
      for (const key of Object.keys(this.timers)) if (key.startsWith("move:")) delete this.timers[key];
    }
    if (data.sheds >= MAX_SHEDS_A_DAY && !data.limitSaid) {
      data.limitSaid = true;
      say(`فصلت السخان ${MAX_SHEDS_A_DAY} مرات اليوم، فما رح شغّل شي لبكرا. إذا بدك ياه، شغّلو إنت.`);
    }
    this.#save();
    return said;
  }

  /** Which heater should be running now, and the move to it once that has held long enough. */
  async #choose({ r, sky, at, hour, heavyOff, plugsOff, running, say }) {
    const data = this.data;
    const { from, to, inHours } = hoursNow(this.hours, at, hour);

    // What the house itself uses, and what the sun leaves over for a heater.
    const drawing = running && r.loadWatts >= running.watts * RUNNING_SHARE ? running.watts : 0;
    const base = r.loadWatts - drawing;
    // With a full battery the panels give only what is used, so the weather is asked.
    const solar = heldBack(r) ? Math.max(r.pvWatts ?? 0, sky?.now?.watts ?? 0) : (r.pvWatts ?? 0);
    const room = r.gridOn ? Infinity : solar - base;
    const fits = (heater, margin) =>
      room >= heater.watts * margin && !(r.ratedWatts && base + heater.watts > r.ratedWatts * INVERTER_MARGIN);
    const best = (margin, below = Infinity) => this.list.find((h) => h.watts < below && fits(h, margin));

    const charged = r.gridOn || r.batteryPercent === undefined || r.batteryPercent >= this.minBattery;
    const wait = data.sheds ? Math.min(MIN_OFF_MINUTES * 2 ** (data.sheds - 1), MAX_OFF_MINUTES) : 0;
    const mayStart =
      inHours && charged && !heavyOff && !plugsOff && drain(r) <= CALM_WATTS && data.sheds < MAX_SHEDS_A_DAY &&
      at - data.lastShedAt >= wait * MINUTE && at - this.lastAt >= SETTLE_MINUTES * MINUTE;

    let want = running; // no change
    let why = "";
    if (running) {
      if (!inHours && !r.gridOn) {
        want = null;
        why = `الشمس خلصت (بعد ${to})`;
      } else if (!fits(running, KEEP_MARGIN)) {
        want = (mayStart && best(UP_MARGIN, running.watts)) || null;
        why = want ? "الشمس ما عادت تكفّي الأكبر" : "الشمس ما عادت تكفّيه";
      } else if (mayStart && !data.byOwner) {
        // A heater the owner chose is not swapped for a bigger one.
        const bigger = best(UP_MARGIN);
        if (bigger && bigger.watts > running.watts) [want, why] = [bigger, r.gridOn ? "إجت كهربا الدولة" : "صار في مجال للأكبر"];
      }
    } else if (mayStart) {
      want = best(UP_MARGIN) ?? null;
      why = r.gridOn ? "إجت كهربا الدولة" : "الشمس بتكفّيه";
    }

    const change = (want?.id ?? null) !== (running?.id ?? null);
    if (change) {
      this.note = `${want ? `رح شغّل ${name(want)}` : `رح طفّي ${name(running)}`}: ${why}، بعد ما يثبت الوضع كم دقيقة.`;
    } else if (running) {
      // No change wanted means it still fits (or the grid is on): a shrinking sun is a change, said above.
      this.note = r.gridOn ? "كهربا الدولة موجودة." : "الشمس بتكفّيه.";
    } else if (at < this.pausedUntil) {
      this.note = "أمر ما نجح، فعم بستنى شوي وبعدين بجرّب.";
    } else if (!inHours) {
      this.note = `برّا ساعات الشمس${from ? ` (من ${from} لـ${to})` : ""}.`;
    } else if (!charged) {
      this.note = `البطارية ${r.batteryPercent}% وبدّها ${this.minBattery}% لتشغّل سخان.`;
    } else if (heavyOff) {
      this.note = "مفتاح الأحمال التقيلة مفصول، فما بشغّل سخان.";
    } else if (plugsOff) {
      this.note = "الغسالات مفصولين، فبرجّعهم قبل ما شغّل سخان.";
    } else if (drain(r) > CALM_WATTS) {
      this.note = "البطارية لسا عم تدفع، فما بشغّل سخان.";
    } else if (data.sheds >= MAX_SHEDS_A_DAY) {
      this.note = "وصلت حد الفصل لليوم، فما رح شغّل شي لبكرا.";
    } else if (!mayStart) {
      this.note = "عم بستنى شوي حتى يستقر الوضع، بعد آخر فصل أو آخر أمر.";
    } else {
      this.note = "الشمس ما بتكفّي أي سخان هلق.";
    }
    const key = `move:${want?.id ?? "off"}`;
    for (const other of Object.keys(this.timers)) if (other.startsWith("move:") && (!change || other !== key)) delete this.timers[other];
    if (!change || at < this.pausedUntil) return;
    // Going down or off is quicker than going up.
    const stopping = want === null || (running && want.watts < running.watts);
    if (!this.#held(key, true, at, stopping ? STOP_MINUTES : START_MINUTES)) return;
    delete this.timers[key];

    if (running) {
      if (!(await this.#send(running, "off"))) return this.#failure("off", `ما قدرت اطفّي ${name(running)}. طفّيه إنت.`, say, at);
      Object.assign(data, { running: null });
      this.failed.off = false;
    }
    if (!want) {
      this.lastAt = at;
      this.pending = running ? { at, before: r.loadWatts, up: false, heater: running } : null;
      say(`طفّيت ${name(running)}: ${why}${from && !inHours ? `. برجّع من ${from} بكرا` : ""}.`);
      return;
    }
    // Never both: the others are sent "off" before this one is switched on.
    for (const other of this.list.filter((h) => h.id !== want.id)) {
      if (!(await this.#send(other, "off"))) {
        return this.#failure("other", `ما قدرت اتأكد إنو ${name(other)} مطفي، فما شغّلت ${name(want)}. بجرّب كمان مرة.`, say, at);
      }
    }
    this.failed.other = false;
    if (await this.#send(want, "on")) {
      Object.assign(data, { running: want.id, byOwner: false });
      this.lastAt = at;
      this.pending = { at, before: r.loadWatts, up: true, heater: want };
      this.failed.on = false;
      say(`${running ? "بدّلت لـ" : "شغّلت "}${name(want)}: ${why}.`);
    } else {
      this.#failure("on", `ما قدرت شغّل ${name(want)}. بجرّب كمان مرة، أو شغّلو إنت.`, say, at);
    }
  }
}
