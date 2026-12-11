// The water heaters, with invented readings and switches that only write down what they were told.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAlerter } from "../src/alerts.js";
import { Heaters, urlCommand } from "../src/heaters.js";
import { LoadSwitch } from "../src/load-switch.js";

const DAY = "2026-12-11";
const at = (minute) => (1000 + minute) * 60_000;

function rig({ fail = [], auto = true, hours } = {}) {
  const sent = [];
  const logged = [];
  const make = (watts) => async (action) => {
    sent.push(`${watts}:${action}`);
    return !fail.includes(`${watts}:${action}`);
  };
  const heaters = new Heaters({
    heaters: [{ id: 1, watts: 1200, command: make(1200) }, { id: 2, watts: 2000, command: make(2000) }],
    hours,
    log: (e) => logged.push(e),
  });
  heaters.setAuto(auto);
  return { heaters, sent, logged };
}

// A house paying for its load out of the battery, with the heaters on or off.
const short = (loadWatts) => ({ loadWatts, dischargeAmps: 10, batteryVolts: 50, pvWatts: 800, gridOn: false, batteryPercent: 70 });
const calm = (loadWatts, extra = {}) => ({ loadWatts, dischargeAmps: 0, batteryVolts: 50, pvWatts: 5000, gridOn: false, batteryPercent: 95, ...extra });
const view = (readings) => ({ readings, ageMinutes: 0 });

/** One look a minute from `from` to `to`; `readings(minute)` says what the inverter shows. */
async function minutes(heaters, from, to, readings, { hour = 12, ...clock } = {}) {
  const said = [];
  for (let m = from; m < to; m++) said.push(...(await heaters.step(view(readings(m)), { day: DAY, hour, at: at(m), ...clock })));
  return said;
}

test("the biggest heater goes first, the next one only after the first is checked", async () => {
  const { heaters, sent } = rig();
  const said = await minutes(heaters, 0, 3, () => short(3500));
  assert.deepEqual(sent, [], "three minutes of shortage are needed first");
  assert.equal(heaters.yielding, true);
  await minutes(heaters, 3, 4, () => short(3500));
  assert.deepEqual(sent, ["2000:off"]);
  // The load drops by what the heater drew, but the battery still pays.
  const later = await minutes(heaters, 4, 20, () => short(1500));
  assert.deepEqual(sent, ["2000:off", "1200:off"]);
  assert.ok(said.length === 0 && later.some((a) => /تأكدت/.test(a.text)), "the drop was checked");
  assert.equal(heaters.yielding, false, "none left to shed");
  assert.deepEqual(Object.keys(heaters.data.cut).sort(), ["1", "2"]);
});

test("nothing is sent while the battery is not paying, or when the grid is on", async () => {
  const { heaters, sent } = rig();
  await minutes(heaters, 0, 15, () => calm(3500));
  await minutes(heaters, 15, 30, () => ({ ...short(3500), gridOn: true }));
  assert.deepEqual(sent, []);
  assert.equal(heaters.yielding, false);
});

test("a heater that cannot be drawing is not shed, and it is off until the owner turns it on", async () => {
  const { heaters, sent } = rig();
  await minutes(heaters, 0, 10, () => short(500)); // less than 60% of the smallest one
  assert.deepEqual(sent, []);
  assert.equal(heaters.yielding, false);
  const off = rig({ auto: false });
  await minutes(off.heaters, 0, 10, () => short(3500));
  assert.deepEqual(off.sent, []);
});

test("old readings are never acted on", async () => {
  const { heaters, sent } = rig();
  for (let m = 0; m < 10; m++) await heaters.step({ readings: short(3500), ageMinutes: 12 }, { day: DAY, hour: 12, at: at(m) });
  assert.deepEqual(sent, []);
});

test("a switch that does not answer is told once, tried again later, and does not hold the heavy load back", async () => {
  const { heaters, sent } = rig({ fail: ["2000:off"] });
  const said = await minutes(heaters, 0, 8, () => short(3500));
  assert.equal(said.filter((a) => /ما قدرت افصل/.test(a.text)).length, 1);
  assert.equal(sent[0], "2000:off");
  assert.equal(sent.includes("1200:off"), true, "the next heater takes its turn");
  assert.equal(heaters.data.cut[2], undefined, "nothing is owed for what did not go off");
});

test("they come back the other way round, only in the sun's hours, and only what it cut", async () => {
  const { heaters, sent } = rig();
  await minutes(heaters, 0, 20, (m) => short(m < 4 ? 3500 : 1500));
  assert.deepEqual(sent, ["2000:off", "1200:off"]);
  sent.length = 0;
  // Grid back at 8 pm: the heaters wait for the morning.
  const night = await minutes(heaters, 20, 120, () => calm(300, { gridOn: true }), { hour: 20 });
  assert.deepEqual(sent, []);
  assert.equal(night.filter((a) => /بعدو مطفي/.test(a.text)).length, 1);
  await minutes(heaters, 120, 260, () => calm(300, { gridOn: true }), { hour: 11 });
  assert.deepEqual(sent, ["1200:on", "2000:on"]);
  assert.equal(heaters.owing, false);
});

test("the sun alone brings one back only with room for it and a charged battery", async () => {
  const { heaters, sent } = rig();
  await minutes(heaters, 0, 20, (m) => short(m < 4 ? 3500 : 1500));
  sent.length = 0;
  // Room for the small heater (5000 - 300) but the battery is low.
  await minutes(heaters, 20, 120, () => calm(300, { batteryPercent: 50 }));
  assert.deepEqual(sent, []);
  await minutes(heaters, 120, 135, () => calm(300));
  assert.deepEqual(sent, ["1200:on"]);
  // Not enough sun left over for the big one on top of the small one.
  await minutes(heaters, 135, 200, () => calm(1500, { pvWatts: 2200 }));
  assert.deepEqual(sent, ["1200:on"]);
});

test("nothing comes back while the heavy-load switch is off", async () => {
  const { heaters, sent } = rig();
  await minutes(heaters, 0, 20, (m) => short(m < 4 ? 3500 : 1500));
  sent.length = 0;
  await minutes(heaters, 20, 200, () => calm(300, { gridOn: true }), { heavyOff: true });
  assert.deepEqual(sent, []);
});

test("the heavy-load switch waits while a heater can still be shed, then acts", async () => {
  const cuts = [];
  const loadSwitch = new LoadSwitch({ command: async (action) => (cuts.push(action), true) });
  loadSwitch.setAuto(true);
  const heavy = (m, heatersFirst) => loadSwitch.step(view(short(3500)), { day: DAY, hour: 12, at: at(m), heatersFirst });
  for (let m = 0; m < 12; m++) await heavy(m, true);
  assert.deepEqual(cuts, []);
  for (let m = 12; m < 20; m++) await heavy(m, false);
  assert.deepEqual(cuts, ["off"]);
});

test("the alerter lets the heaters go before the heavy-load switch and tells the owner", async () => {
  const { heaters, sent } = rig();
  const cuts = [];
  const loadSwitch = new LoadSwitch({ command: async (action) => (cuts.push(action), true) });
  loadSwitch.setAuto(true);
  let minute = 0;
  const told = [];
  const tick = createAlerter({
    monitor: { current: async () => view(minute < 4 ? short(3500) : short(1500)) },
    announce: async (text) => told.push(text),
    heaters,
    loadSwitch,
    now: () => Date.UTC(2026, 11, 11, 9, 0) + minute * 60_000, // noon in Beirut
  });
  for (; minute < 8; minute++) await tick();
  assert.deepEqual(sent, ["2000:off"]);
  assert.deepEqual(cuts, [], "the heavy load is still on");
  assert.ok(told.some((text) => /فصلت سخان 2000 واط/.test(text)));
});

test("a heater's two links work only when both are secure addresses", async () => {
  const urls = [];
  const fetchImpl = async (url) => (urls.push(url), { ok: true });
  assert.equal(urlCommand({ offUrl: "https://x.test/off", onUrl: "http://x.test/on", fetchImpl }), undefined);
  assert.equal(urlCommand({ offUrl: "", onUrl: "", fetchImpl }), undefined);
  const command = urlCommand({ offUrl: "https://x.test/off", onUrl: "https://x.test/on", fetchImpl });
  assert.equal(await command("off"), true);
  assert.deepEqual(urls, ["https://x.test/off"]);
});

test("the logs say what was switched, never a reading or a link", async () => {
  const { heaters, logged } = rig();
  await minutes(heaters, 0, 5, () => short(3500));
  assert.deepEqual(logged, [{ event: "heater", action: "off", ok: true }]);
});
