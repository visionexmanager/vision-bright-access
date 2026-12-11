// The water heaters, with invented readings and switches that only write down what they were told.
// One rule runs through all of it: the two heaters are never on together.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAlerter } from "../src/alerts.js";
import { Heaters, urlCommand } from "../src/heaters.js";
import { LoadSwitch } from "../src/load-switch.js";

const DAY = "2026-12-11";
const at = (minute) => (1000 + minute) * 60_000;

/** A house with two heaters whose switches are real enough to remember their state. */
function world({ fail = [], auto = true, hours } = {}) {
  const w = {
    on: { 1200: false, 2000: false },
    sent: [],
    logged: [],
    house: 500, // what the house uses without the heaters
    pv: 3000,
    battery: 95,
    grid: false,
    drainAmps: 0,
    bothOn: false,
  };
  const make = (watts) => async (action) => {
    w.sent.push(`${watts}:${action}`);
    if (fail.includes(`${watts}:${action}`)) return false;
    w.on[watts] = action === "on";
    return true;
  };
  w.heaters = new Heaters({
    heaters: [{ id: 1, watts: 1200, command: make(1200) }, { id: 2, watts: 2000, command: make(2000) }],
    hours,
    log: (e) => w.logged.push(e),
  });
  if (auto) w.heaters.setAuto(true);
  w.readings = () => ({
    loadWatts: w.house + (w.on[1200] ? 1200 : 0) + (w.on[2000] ? 2000 : 0),
    pvWatts: w.pv,
    batteryPercent: w.battery,
    batteryVolts: 50,
    dischargeAmps: w.drainAmps,
    gridOn: w.grid,
  });
  return w;
}

/** One look a minute from `from` to `to`; `change(minute)` may alter the world first. */
async function run(w, from, to, change = () => {}, { hour = 12, ...clock } = {}) {
  const said = [];
  for (let m = from; m < to; m++) {
    change(m);
    said.push(...(await w.heaters.step({ readings: w.readings(), ageMinutes: 0 }, { day: DAY, hour, at: at(m), ...clock })));
    assert.ok(!(w.on[1200] && w.on[2000]), `both heaters were on at minute ${m}`);
  }
  return said;
}

const running = (w) => Object.keys(w.on).filter((watts) => w.on[watts]).join("+") || "none";

test("turning it on switches both heaters off first, and says so", async () => {
  const w = world({ auto: false });
  await run(w, 0, 10);
  assert.deepEqual(w.sent, [], "nothing happens while it is off");
  w.heaters.setAuto(true);
  const said = await run(w, 10, 11);
  assert.deepEqual(w.sent.sort(), ["1200:off", "2000:off"]);
  assert.ok(said.some((a) => /طفّيت السخانين/.test(a.text)));
});

test("with room for the big one it runs the big one alone", async () => {
  const w = world(); // 3000 W of sun, 500 W for the house: 2500 W to spare
  await run(w, 0, 30);
  assert.equal(running(w), "2000");
  assert.ok(w.sent.includes("1200:off"), "the small one is told off before the big one is switched on");
  assert.ok(w.sent.indexOf("1200:off") < w.sent.indexOf("2000:on"));
});

test("with room for the small one only it runs the small one alone", async () => {
  const w = world();
  w.pv = 2000; // 1500 W to spare: enough for 1200, not for 2000
  await run(w, 0, 30);
  assert.equal(running(w), "1200");
  assert.ok(!w.sent.includes("2000:on"));
});

test("with room for neither, none runs", async () => {
  const w = world();
  w.pv = 1200;
  await run(w, 0, 40);
  assert.equal(running(w), "none");
});

test("when the sun grows the small one gives way to the big one, never overlapping", async () => {
  const w = world();
  w.pv = 2000;
  await run(w, 0, 30);
  assert.equal(running(w), "1200");
  w.pv = 3500;
  const said = await run(w, 30, 60);
  assert.equal(running(w), "2000");
  assert.ok(said.some((a) => /بدّلت لـسخان 2000 واط/.test(a.text)));
  assert.ok(w.sent.lastIndexOf("1200:off") < w.sent.lastIndexOf("2000:on"));
});

test("when the sun shrinks the big one gives way to the small one, or to none", async () => {
  const w = world();
  await run(w, 0, 30);
  assert.equal(running(w), "2000");
  w.pv = 2000; // 2000 W of heater no longer fits, 1200 W still does
  await run(w, 30, 50);
  assert.equal(running(w), "1200");
  w.pv = 900;
  await run(w, 50, 70);
  assert.equal(running(w), "none");
});

test("when the battery pays, the running heater goes first and the heavy load waits for it", async () => {
  const w = world();
  await run(w, 0, 30);
  assert.equal(running(w), "2000");
  w.pv = 800;
  w.drainAmps = 40; // 2000 W out of the battery
  await run(w, 30, 32);
  assert.equal(w.heaters.yielding, true);
  const said = await run(w, 32, 40);
  assert.equal(running(w), "none");
  assert.ok(said.some((a) => a.urgent && /فصلت سخان 2000 واط/.test(a.text)));
  assert.equal(w.heaters.yielding, false, "nothing left to shed");
});

test("after a shortage nothing starts for a while", async () => {
  const w = world();
  await run(w, 0, 30);
  w.drainAmps = 40;
  await run(w, 30, 40); // shed
  w.drainAmps = 0;
  await run(w, 40, 55); // sun is back, but the wait (20 minutes) has not passed
  assert.equal(running(w), "none");
  await run(w, 55, 90);
  assert.notEqual(running(w), "none");
});

test("it never starts on a low battery, outside the sun's hours, or while the heavy load is off", async () => {
  const low = world();
  low.battery = 50;
  await run(low, 0, 40);
  assert.equal(running(low), "none");
  const night = world();
  await run(night, 0, 40, () => {}, { hour: 20 });
  assert.equal(running(night), "none");
  const heavy = world();
  await run(heavy, 0, 40, () => {}, { heavyOff: true });
  assert.equal(running(heavy), "none");
});

test("a running heater is switched off when the sun's hours end, unless the grid is on", async () => {
  const w = world();
  await run(w, 0, 30);
  assert.equal(running(w), "2000");
  await run(w, 30, 45, () => {}, { hour: 20 });
  assert.equal(running(w), "none");
  const grid = world();
  await run(grid, 0, 30);
  grid.grid = true;
  await run(grid, 30, 45, () => {}, { hour: 20 });
  assert.equal(running(grid), "2000", "on the grid, nothing is taken from the battery");
});

test("the status says whether it is on, which heater runs, and why", async () => {
  const unset = new Heaters();
  assert.match(unset.describe(), /مش مضبوطة/);

  const w = world({ auto: false });
  assert.match(w.heaters.describe(), /موقّفة/);
  w.heaters.setAuto(true);
  await run(w, 0, 1);
  assert.match(w.heaters.describe(), /شغّالة/);
  assert.match(w.heaters.describe(), /طفّيت السخانين، وبستنى/);
  const stuck = world({ fail: ["1200:off"] });
  await run(stuck, 0, 1);
  assert.match(stuck.heaters.describe(), /لسا ما تأكدت/);

  await run(w, 1, 30);
  assert.match(w.heaters.describe(), /سخان 2000 واط شغّال/);
  assert.match(w.heaters.describe(), /الشمس بتكفّيه/);

  w.pv = 900;
  await run(w, 30, 33);
  assert.match(w.heaters.describe(), /رح طفّي سخان 2000 واط: الشمس ما عادت تكفّيه/);

  const dark = world();
  await run(dark, 0, 5, () => {}, { hour: 20 });
  assert.match(dark.heaters.describe(), /ما في سخان شغّال.*برّا ساعات الشمس/);
  const low = world();
  low.battery = 50;
  await run(low, 0, 5);
  assert.match(low.heaters.describe(), /البطارية 50% وبدّها 80%/);
  const heavy = world();
  await run(heavy, 0, 5, () => {}, { heavyOff: true });
  assert.match(heavy.heaters.describe(), /مفتاح الأحمال التقيلة مفصول/);
  const cloudy = world();
  cloudy.pv = 1200;
  await run(cloudy, 0, 3);
  assert.match(cloudy.heaters.describe(), /عم بستنى شوي حتى يستقر/, "just after the first look it settles");
  await run(cloudy, 3, 9);
  assert.match(cloudy.heaters.describe(), /ما بتكفّي أي سخان/);

  const stopped = world();
  await run(stopped, 0, 30);
  stopped.heaters.setAuto(false);
  assert.match(stopped.heaters.describe(), /موقّفة.*سخان 2000 واط بعدو شغّال/);

  const stale = world();
  await stale.heaters.step({ readings: stale.readings(), ageMinutes: 30 }, { day: DAY, hour: 12, at: at(0) });
  assert.match(stale.heaters.describe(), /ما عندي قراءة حديثة/);
});

test("a heater is not switched on unless the other one has answered 'off'", async () => {
  const w = world({ fail: ["1200:off"], auto: false });
  w.heaters.data.auto = true; // already synced, so the start itself is what is tested
  const said = await run(w, 0, 40);
  assert.equal(running(w), "none");
  assert.ok(!w.sent.includes("2000:on"));
  assert.equal(said.filter((a) => /ما قدرت اتأكد/.test(a.text)).length, 1, "said once");
});

test("a switch that does not answer is told once and tried again later", async () => {
  const w = world({ fail: ["2000:on"] });
  const said = await run(w, 0, 60);
  assert.equal(said.filter((a) => /ما قدرت شغّل سخان 2000/.test(a.text)).length, 1);
  assert.ok(w.sent.filter((s) => s === "2000:on").length >= 2, "it tried again");
});

test("a failed shed is told, and lets the heavy-load switch act", async () => {
  const w = world({ fail: ["2000:off"] });
  w.heaters.data.running = 2;
  w.heaters.data.sync = false;
  w.on[2000] = true;
  w.drainAmps = 40;
  w.pv = 800;
  const said = await run(w, 0, 6);
  assert.ok(said.some((a) => /ما قدرت افصل سخان 2000/.test(a.text)));
  assert.equal(w.heaters.yielding, false);
});

test("old readings are never acted on", async () => {
  const w = world();
  for (let m = 0; m < 30; m++) await w.heaters.step({ readings: w.readings(), ageMinutes: 12 }, { day: DAY, hour: 12, at: at(m) });
  assert.deepEqual(w.sent, []);
});

test("the heavy-load switch waits while a heater can still be shed, then acts", async () => {
  const cuts = [];
  const loadSwitch = new LoadSwitch({ command: async (action) => (cuts.push(action), true) });
  loadSwitch.setAuto(true);
  const readings = { loadWatts: 3500, dischargeAmps: 10, batteryVolts: 50, pvWatts: 800, gridOn: false, batteryPercent: 70 };
  const heavy = (m, heatersFirst) => loadSwitch.step({ readings, ageMinutes: 0 }, { day: DAY, hour: 12, at: at(m), heatersFirst });
  for (let m = 0; m < 12; m++) await heavy(m, true);
  assert.deepEqual(cuts, []);
  for (let m = 12; m < 20; m++) await heavy(m, false);
  assert.deepEqual(cuts, ["off"]);
});

test("the alerter lets the heater go before the heavy-load switch and tells the owner", async () => {
  const w = world();
  w.heaters.data.sync = false;
  w.heaters.data.running = 2;
  w.on[2000] = true;
  w.pv = 800;
  w.drainAmps = 40;
  const cuts = [];
  const loadSwitch = new LoadSwitch({ command: async (action) => (cuts.push(action), true) });
  loadSwitch.setAuto(true);
  let minute = 0;
  const told = [];
  const tick = createAlerter({
    monitor: { current: async () => ({ readings: w.readings(), ageMinutes: 0 }) },
    announce: async (text) => told.push(text),
    heaters: w.heaters,
    loadSwitch,
    now: () => Date.UTC(2026, 11, 11, 9, 0) + minute * 60_000, // noon in Beirut
  });
  for (; minute < 5; minute++) await tick();
  assert.equal(running(w), "none");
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
  const w = world();
  await run(w, 0, 30);
  assert.ok(w.logged.length > 0);
  assert.ok(w.logged.every((e) => Object.keys(e).sort().join() === "action,event,ok" && e.event === "heater"));
});
