// The one part of the service that acts on the house. Every URL, size and
// reading here is invented; no request leaves the test.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAlerter, overPanels } from "../src/alerts.js";
import { createBot } from "../src/bot.js";
import { GridChat } from "../src/grid-chat.js";
import { LoadSwitch, parseHours } from "../src/load-switch.js";
import { sunWindow } from "../src/sun.js";

const OFF = "https://switch.example/off?key=SECRET";
const ON = "https://switch.example/on?key=SECRET";

const heavy = { loadWatts: 2500, pvWatts: 900, dischargeAmps: 30, batteryVolts: 52, batteryPercent: 70, gridOn: false };
const dropped = { loadWatts: 500, pvWatts: 900, dischargeAmps: 0, batteryVolts: 52, batteryPercent: 70, gridOn: false };
const sunny = { ...dropped, pvWatts: 3500 };

function rig({ auto = true, ...options } = {}) {
  const calls = [];
  const logged = [];
  const box = { ok: true };
  const loadSwitch = new LoadSwitch({
    offUrl: OFF, onUrl: ON, log: (e) => logged.push(e),
    fetchImpl: async (url) => {
      if (!box.ok) throw new TypeError(`fetch failed ${url}`);
      calls.push(url === OFF ? "off" : "on");
      return { ok: true };
    },
    ...options,
  });
  if (auto) loadSwitch.setAuto(true);
  const said = [];
  // One look a minute from `from` to `to`, all showing the same thing.
  const run = async (from, to, readings, { hour = 12, day = "2026-12-07", ageMinutes = 0, sky } = {}) => {
    for (let m = from; m <= to; m += 1) {
      const out = await loadSwitch.step({ readings, ageMinutes }, { day, hour, at: m * 60_000 }, sky);
      said.push(...out.map((a) => a.text));
    }
  };
  return { loadSwitch, calls, said, logged, box, run };
}

test("it does nothing until turned on, and nothing without both https links", async () => {
  const idle = rig({ auto: false });
  await idle.run(0, 30, heavy);
  assert.deepEqual(idle.calls, []);
  for (const options of [{ onUrl: "" }, { offUrl: "http://switch.example/off" }]) {
    const half = rig(options);
    assert.equal(half.loadSwitch.configured, false);
    await half.run(0, 30, heavy);
    assert.deepEqual(half.calls, []);
  }
  assert.deepEqual(parseHours("7-22"), [7, 22]);
  for (const bad of ["", "22-7", "8", "1-30"]) assert.deepEqual(parseHours(bad), [8, 17]);
});

test("only a heavy load the battery has paid for six minutes is switched off", async () => {
  const r = rig();
  await r.run(0, 5, heavy);
  assert.deepEqual(r.calls, [], "not yet");
  await r.run(6, 6, heavy);
  assert.deepEqual(r.calls, ["off"]);
  assert.match(r.said[0], /فصلت المفتاح.*2\.5 كيلو واط.*على 70 بالمية/);

  for (const readings of [
    { ...heavy, dischargeAmps: 0 }, // the panels or the grid are carrying it
    { ...heavy, loadWatts: 600 }, // not a heavy load
  ]) {
    const quiet = rig();
    await quiet.run(0, 30, readings);
    assert.deepEqual(quiet.calls, []);
  }
  const old = rig();
  await old.run(0, 30, heavy, { ageMinutes: 12 });
  assert.deepEqual(old.calls, [], "old readings are never acted on");
});

test("after the cut it checks, waits for room, then switches back on", async () => {
  const r = rig();
  await r.run(0, 6, heavy);
  await r.run(7, 12, dropped);
  assert.match(r.said[1], /تأكدت: المصروف نزل من 2\.5 كيلو واط لـ500 واط/);
  await r.run(13, 60, dropped);
  assert.deepEqual(r.calls, ["off"], "900 W of sun cannot carry the 2 kW that went");
  await r.run(61, 70, sunny);
  assert.deepEqual(r.calls, ["off"], "ten minutes of room first");
  await r.run(71, 71, sunny);
  assert.deepEqual(r.calls, ["off", "on"]);
  assert.match(r.said.at(-1), /رجّعت شغّلت المفتاح: الشمس صارت بتكفّي/);
});

test("the grid brings it back, a full battery asks the weather, and night does not", async () => {
  const grid = rig();
  await grid.run(0, 6, heavy);
  await grid.run(7, 40, { ...dropped, gridOn: true });
  assert.deepEqual(grid.calls, ["off", "on"]);
  assert.match(grid.said.at(-1), /إجت كهربا الدولة/);

  const full = { ...dropped, pvWatts: 600, batteryPercent: 100 };
  const blind = rig();
  await blind.run(0, 6, heavy);
  await blind.run(7, 60, full);
  assert.deepEqual(blind.calls, ["off"]);
  await blind.run(61, 75, full, { sky: { now: { watts: 3500 } } });
  assert.deepEqual(blind.calls, ["off", "on"]);

  const night = rig();
  await night.run(0, 6, heavy, { hour: 20 });
  await night.run(7, 60, { ...dropped, gridOn: true }, { hour: 20 });
  assert.deepEqual(night.calls, ["off"]);
  assert.equal(night.said.filter((t) => /المفتاح بعدو مطفي/.test(t)).length, 1);
  await night.run(900, 915, { ...dropped, gridOn: true }, { hour: 9, day: "2026-12-08" });
  assert.deepEqual(night.calls, ["off", "on"]);
});

test("with the sun as its hours it comes back only inside the Alexa schedule", async () => {
  const minute = (iso) => Date.parse(iso) / 60_000;
  const grid = { ...dropped, gridOn: true };
  // Winter: sunrise 06:30, sunset 16:31, so on from about 07:30 to about 15:15 (local, UTC+2).
  const hours = sunWindow(33.4, 35.35);

  const noon = rig({ hours });
  const a = minute("2026-12-09T10:00:00Z");
  await noon.run(a, a + 6, heavy);
  await noon.run(a + 7, a + 60, grid);
  assert.deepEqual(noon.calls, ["off", "on"], "at midday the grid is reason enough");

  const dusk = rig({ hours });
  const b = minute("2026-12-09T13:10:00Z"); // 15:10, five minutes before the end of the window
  await dusk.run(b, b + 6, heavy);
  await dusk.run(b + 7, b + 80, grid);
  assert.deepEqual(dusk.calls, ["off"], "the Alexa schedule has turned it off by now; it is not put back");
  assert.equal(dusk.said.filter((t) => /المفتاح بعدو مطفي/.test(t)).length, 1);
  assert.match(dusk.said.find((t) => /المفتاح بعدو مطفي/.test(t)), /15:\d\d/);

  const early = minute("2026-12-10T05:20:00Z"); // 07:20, before sunrise + 1 hour
  await dusk.run(early, early + 5, grid, { day: "2026-12-10" });
  assert.deepEqual(dusk.calls, ["off"], "not before the Alexa switches it on");
  await dusk.run(early + 6, early + 40, grid, { day: "2026-12-10" });
  assert.deepEqual(dusk.calls, ["off", "on"], "and back on once the morning window opens");
});

test("a sample taken before the cut says nothing about it", async () => {
  const r = rig();
  await r.run(0, 6, heavy);
  await r.run(7, 12, heavy, { ageMinutes: 9 }); // still the old picture
  assert.equal(r.said.length, 1);
  await r.run(13, 13, dropped);
  assert.match(r.said.at(-1), /تأكدت/);
});

test("a switch that did not obey is neither repeated nor switched on later", async () => {
  const r = rig();
  await r.run(0, 60, heavy);
  assert.deepEqual(r.calls, ["off"]);
  assert.match(r.said.join(" "), /المصروف ما نزل.*ما رح رجّع شغّلو لحالي/);
  await r.run(61, 100, sunny);
  assert.deepEqual(r.calls, ["off"]);
});

test("another heavy load after a good cut keeps the cut; one switched back by hand is cut again", async () => {
  const r = rig();
  await r.run(0, 6, heavy);
  await r.run(7, 12, dropped);
  // Still short, but no higher than after the cut: nothing more to send.
  await r.run(13, 30, { ...heavy, loadWatts: 700 });
  assert.deepEqual(r.calls, ["off"]);
  await r.run(31, 40, heavy);
  assert.deepEqual(r.calls, ["off", "off"]);
  await r.run(41, 60, heavy);
  assert.ok(r.loadSwitch.data.cut, "the first cut is still owed a switching on");
  assert.match(r.said.join(" "), /يمكن مش على المفتاح/);
});

test("after four cuts in a day it stays off", async () => {
  const r = rig();
  let minute = 0;
  for (let i = 0; i < 4; i += 1) {
    await r.run(minute, minute + 6, heavy);
    await r.run(minute + 7, minute + 120, sunny);
    minute += 121;
  }
  assert.deepEqual(r.calls, ["off", "on", "off", "on", "off", "on", "off"]);
  assert.match(r.said.join(" "), /فبتركو مطفي لبكرا/);
});

test("a failed call is told once, shows no link, and what is owed survives a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "switch-"));
  try {
    const file = join(dir, "switch.json");
    const r = rig({ file });
    r.box.ok = false;
    await r.run(0, 30, heavy);
    assert.equal(r.said.filter((t) => /ما قدرت افصل/.test(t)).length, 1);
    assert.doesNotMatch(JSON.stringify([r.logged, r.said]), /SECRET|switch\.example/);
    r.box.ok = true;
    await r.run(31, 34, heavy);
    await r.run(35, 41, dropped);
    const again = new LoadSwitch({ offUrl: OFF, onUrl: ON, file });
    assert.equal(again.active, true);
    assert.equal(again.data.cut.checked, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the warning says a cut is coming, and the switch is told about before Telegram trouble", async () => {
  assert.match(overPanels(heavy, 12, true).text, /بفصل المفتاح/);
  assert.match(overPanels(heavy, 12).text, /طفّي الحمل التقيل/);

  const r = rig();
  const said = [];
  let now = Date.parse("2026-12-07T10:00:00Z");
  const tick = createAlerter({
    monitor: { current: async () => ({ readings: heavy, ageMinutes: 0 }) },
    loadSwitch: r.loadSwitch,
    announce: async (text) => {
      said.push(text);
      throw new Error("refused");
    },
    now: () => now,
  });
  for (let i = 0; i <= 8; i += 1, now += 60_000) await tick();
  assert.deepEqual(r.calls, ["off"], "an unreachable Telegram does not stop it, nor repeat it");
  assert.equal(said.filter((t) => /فصلت المفتاح/.test(t)).length, 1);
});

test("the buttons work from the owner's chat and never from the grid group", async () => {
  const r = rig({ auto: false });
  const sent = [];
  const gridChat = new GridChat();
  gridChat.set("-900");
  const press = (data, id) => ({ callback_query: { id: "q", data, message: { chat: { id, type: "group" } } } });
  const batches = [
    [],
    [press("swoff", -900), press("swon", -900), press("autoon", -900), { message: { text: "/swoff", chat: { id: -900, type: "group" } } }],
    [press("swoff", -500), press("swon", -500), press("autoon", -500)],
  ];
  const poll = createBot({
    token: "T", chatId: "-500", gridChat, loadSwitch: r.loadSwitch,
    monitor: { current: async () => ({ readings: {}, ageMinutes: 0 }) },
    fetchImpl: async (url, init) => {
      const method = url.split("/").at(-1);
      if (method === "sendMessage") sent.push(JSON.parse(init.body).text);
      const result = method === "getUpdates" ? (batches.shift() ?? []).map((u, i) => ({ update_id: i + 1, ...u })) : {};
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    },
  });
  await poll();
  await poll();
  assert.deepEqual([r.calls, r.loadSwitch.active], [[], false]);
  await poll();
  assert.deepEqual([r.calls, r.loadSwitch.active], [["off", "on"], true]);
  assert.match(sent.at(-1), /الفصل التلقائي شغّال/);
});
