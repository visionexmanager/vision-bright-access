// The washing machines' plugs, with invented readings and switches that only write down what they were told.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAlerter } from "../src/alerts.js";
import { createBot } from "../src/bot.js";
import { LoadSwitch } from "../src/load-switch.js";
import { Plugs } from "../src/plugs.js";

const DAY = "2026-12-16";
const at = (minute) => (1000 + minute) * 60_000;

/** A house where `wash` watts are drawn by whichever machine is running, if its plug is on. */
function world({ fail = [], auto = true, running = 1, wash = 2000 } = {}) {
  const w = { on: { 1: true, 2: true, 3: true }, sent: [], house: 500, pv: 1000, grid: false, running, wash };
  w.plugs = new Plugs({
    plugs: [1, 2, 3].map((id) => ({
      id,
      command: async (action) => {
        w.sent.push(`${id}:${action}`);
        if (fail.includes(`${id}:${action}`)) return false;
        w.on[id] = action === "on";
        return true;
      },
    })),
  });
  if (auto) w.plugs.setAuto(true);
  w.readings = () => {
    const loadWatts = w.house + (w.running && w.on[w.running] ? w.wash : 0);
    const short = w.grid ? 0 : Math.max(loadWatts - w.pv, 0);
    return { loadWatts, pvWatts: w.pv, batteryPercent: 90, batteryVolts: 50, dischargeAmps: short / 50, gridOn: w.grid };
  };
  return w;
}

async function run(w, from, to, clock = {}) {
  const said = [];
  for (let m = from; m < to; m++) {
    said.push(...(await w.plugs.step({ readings: w.readings(), ageMinutes: 0 }, { day: DAY, hour: 12, at: at(m), ...clock })));
  }
  return said;
}

const offs = ["1:off", "2:off", "3:off"];
const ons = ["1:on", "2:on", "3:on"];

test("nothing is switched while the automatic cut-off is off", async () => {
  const w = world({ auto: false });
  await run(w, 0, 30);
  assert.deepEqual(w.sent, []);
});

test("a shortage cuts all three, and they come back once the sun is enough", async () => {
  const w = world();
  await run(w, 0, 4);
  assert.deepEqual(w.sent, [], "not before it has lasted");
  await run(w, 4, 15);
  assert.deepEqual(w.sent, offs);
  assert.equal(w.plugs.off.length, 3);
  w.pv = 4000;
  await run(w, 15, 45);
  assert.deepEqual(w.sent, [...offs, ...ons]);
  assert.equal(w.plugs.data.cut, null);
});

test("when the load does not drop nothing was running, so they go straight back on, once", async () => {
  const w = world({ running: 0 });
  w.house = 1800;
  await run(w, 0, 60);
  assert.deepEqual(w.sent, [...offs, ...ons]);
  assert.equal(w.plugs.yielding, false);
});

test("a plug the owner switched off is never touched", async () => {
  const w = world();
  assert.equal(await w.plugs.manual(3, "off"), true);
  await run(w, 0, 15);
  w.pv = 4000;
  await run(w, 15, 45);
  assert.deepEqual(w.sent, ["3:off", "1:off", "2:off", "1:on", "2:on"]);
  assert.equal(w.on[3], false);
});

test("nothing comes back while the heavy-load switch is off", async () => {
  const w = world();
  await run(w, 0, 15);
  w.pv = 4000;
  await run(w, 15, 60, { heavyOff: true });
  assert.deepEqual(w.sent, offs);
});

test("old readings switch nothing", async () => {
  const w = world();
  for (let m = 0; m < 30; m++) await w.plugs.step({ readings: w.readings(), ageMinutes: 15 }, { day: DAY, hour: 12, at: at(m) });
  assert.deepEqual(w.sent, []);
});

test("good sun for a wash is said once a day, even with the cut-off off", async () => {
  const w = world({ auto: false, running: 0 });
  w.pv = 3000;
  const said = await run(w, 0, 60);
  assert.equal(said.length, 1);
});

test("the heavy-load switch waits for the plugs, then takes over if they did not help", async () => {
  const w = world({ running: 0 });
  w.house = 1800;
  const main = [];
  const loadSwitch = new LoadSwitch({ command: async (action) => (main.push(`${action}@${minute}`), true) });
  loadSwitch.setAuto(true);
  let minute = 0;
  const tick = createAlerter({
    monitor: { current: async () => ({ readings: w.readings(), rows: [], answered: 1, sampleAge: 0, ageMinutes: 0 }) },
    announce: async () => {},
    plugs: w.plugs,
    loadSwitch,
    now: () => at(minute),
  });
  for (; minute < 25; minute++) await tick();
  assert.deepEqual(w.sent, [...offs, ...ons]);
  assert.equal(main.length, 1);
  assert.ok(Number(main[0].split("@")[1]) >= 16, `the house switch went at ${main[0]}`);
});

test("the owner's button reaches its own plug, and no other", async () => {
  const w = world();
  const batches = [[], [{ update_id: 1, callback_query: { id: "q", data: "plug2off", message: { chat: { id: 7 } } } }]];
  const fetchImpl = async (url) => {
    const result = url.endsWith("getUpdates") ? (batches.shift() ?? []) : {};
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };
  const poll = createBot({ token: "T", chatId: "7", monitor: {}, plugs: w.plugs, fetchImpl });
  await poll();
  await poll();
  assert.deepEqual(w.sent, ["2:off"]);
  assert.deepEqual(w.plugs.data.ownerOff, [2]);
});
