// Estimates, the history of the last days, and the alerts built on them. Every
// size and reading here is invented.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAlerter, evaluate } from "../src/alerts.js";
import { createBot } from "../src/bot.js";
import { History } from "../src/history.js";
import { arDuration, gridHours, heater, runtime, week } from "../src/insights.js";
import { interpret } from "../src/readings.js";

const sample = (time, readings = {}, day = "2026-12-07") => ({
  readings: { sampledAt: `${day} ${time}:00`, ...readings },
  ageMinutes: 0,
});

test("the inverter's rated power is read, and never mistaken for the load", () => {
  const rated = { title: "Nonimal Output Active Power", value: "4000", unit: "W" };
  assert.deepEqual(interpret([rated]), { ratedWatts: 4000 });
  const both = interpret([rated, { title: "Output Active Power", value: "500", unit: "W" }]);
  assert.equal(both.loadWatts, 500);
});

test("durations read naturally", () => {
  assert.equal(arDuration(2), "أقل من 5 دقايق");
  assert.equal(arDuration(60), "ساعة");
  assert.equal(arDuration(135), "ساعتين و15 دقيقة");
  assert.equal(arDuration(305), "5 ساعات و5 دقايق");
});

test("how long the battery lasts", () => {
  const size = { batteryWh: 10_000 };
  // 70% above the 10% reserve = 7000 Wh, at 50 V x 20 A = 1000 W.
  assert.match(runtime({ batteryPercent: 80, batteryVolts: 50, dischargeAmps: 20 }, size), /بتكفّي حوالي 7 ساعات /);
  assert.match(runtime({ batteryPercent: 80, loadWatts: 900, gridOn: true }, size), /إذا قطعت الدولة هلق:.*7 ساعات/);
  assert.match(runtime({ batteryPercent: 80, loadWatts: 500, pvWatts: 2000 }, size), /ما عم تنقص/);
  assert.match(runtime({ batteryPercent: 8, loadWatts: 500 }, size), /خالصة/);
  assert.match(runtime({ batteryPercent: 80 }, {}), /مش مضبوطة/);
});

test("whether the heater can go on", () => {
  const size = { batteryWh: 10_000, heaterWatts: 1500 };
  assert.match(heater({ loadWatts: 2000, ratedWatts: 3000 }, size), /^لأ\..*فوق قدرة/);
  assert.match(heater({ loadWatts: 300, pvWatts: 2500 }, size), /الألواح لحالها/);
  assert.match(heater({ loadWatts: 300, gridOn: true }, size), /كهربا الدولة موجودة/);
  assert.match(heater({ loadWatts: 300, gridOn: false, batteryPercent: 90 }, size), /^فيك.*20 بالمية/);
  assert.match(heater({ loadWatts: 300, gridOn: false, batteryPercent: 30 }, size), /^الأحسن لأ/);
  // The grid is there but the house is running off the battery anyway.
  assert.match(heater({ loadWatts: 300, gridOn: true, dischargeAmps: 12, batteryPercent: 90 }, size), /من البطارية/);
  assert.match(heater({ loadWatts: 300 }, {}), /مش مضبوطة/);
});

test("grid hours are counted from the samples, with holes left out", () => {
  let now = Date.parse("2026-12-07T01:08:00Z"); // 03:08 where the inverter is
  const history = new History({ now: () => now });
  for (const [time, gridOn] of [
    ["01:00", false], ["01:05", true], ["01:10", true], ["01:15", false],
    ["03:00", true], ["03:05", true], // nothing was seen in between
    ["03:05", true], // the same sample again
  ]) {
    history.record(sample(time, { gridOn }));
  }
  const today = history.day("2026-12-07");
  assert.equal(today.gridMinutes, 15);
  assert.equal(today.seenMinutes, 20);
  assert.deepEqual(today.periods, [["01:05", "01:15"], ["03:00", "03:05"]]);
  assert.match(gridHours(today, history.gridNow()), /15 دقيقة: من 01:05 لـ01:15، من 03:00 ولهلق/);
  assert.match(gridHours(undefined, false), /لسا ما عندي/);
  now += 30 * 60_000;
  assert.equal(history.gridNow(), false, "half an hour without a sample: not said to be on still");
});

test("the history survives a restart, keeps eight days and ignores an early total", () => {
  const folder = mkdtempSync(join(tmpdir(), "history-"));
  try {
    const file = join(folder, "history.json");
    const history = new History({ file });
    for (let d = 1; d <= 10; d += 1) {
      const day = `2026-11-${String(d).padStart(2, "0")}`;
      history.record(sample("02:00", { energyTodayKwh: 99 }, day)); // yesterday's, not yet reset
      history.record(sample("17:00", { energyTodayKwh: d }, day));
    }
    const kept = new History({ file }).days();
    assert.equal(kept.length, 8);
    assert.deepEqual([kept[0].kwh, kept.at(-1).kwh], [3, 10]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const events = [];
  const unwritable = new History({ file: join(folder, "gone", "h.json"), log: (e) => events.push(e.event) });
  unwritable.record(sample("10:00"));
  unwritable.record(sample("10:05"));
  assert.equal(unwritable.days().length, 1);
  assert.deepEqual(events, ["history_not_saved"]);
});

test("the weekly report names the best and weakest finished days", () => {
  const days = [
    { day: "2026-12-05", kwh: 6, seenMinutes: 1440, gridMinutes: 240 },
    { day: "2026-12-06", kwh: 10, seenMinutes: 100, gridMinutes: 0 },
    { day: "2026-12-07", kwh: 1, seenMinutes: 600, gridMinutes: 0 },
  ];
  const noon = week(days, { day: "2026-12-07", hour: 12 });
  assert.match(noon, /بآخر يومين.*16 كيلو واط ساعة، بمعدّل 8/);
  assert.match(noon, /أحسن يوم الأحد \(10\)، وأضعف يوم السبت \(6\)/);
  assert.match(noon, /الدولة إجت بمعدّل 4 ساعات/);
  assert.match(week(days, { day: "2026-12-07", hour: 19 }), /أضعف يوم الإثنين \(1\)/);
  assert.match(week([], { day: "2026-12-07", hour: 12 }), /لسا ما عندي/);
});

// Readings held over several minutes, one look each `step`.
function watch(readings, { hour, minutes, step = 5, day = "2026-12-07" }) {
  let state = evaluate(undefined, { readings: {}, ageMinutes: 0 }, { day, hour, at: 0 }).state;
  const said = [];
  for (let m = 0; m <= minutes; m += step) {
    const result = evaluate(state, { readings, ageMinutes: 0 }, { day, hour, at: m * 60_000 });
    state = result.state;
    said.push(...result.alerts.map((a) => ({ ...a, minute: m })));
  }
  return said;
}

test("a heavy load at night is said once, and rings only without the grid", () => {
  const said = watch({ loadWatts: 1500, gridOn: false }, { hour: 2, minutes: 60 });
  assert.equal(said.length, 1);
  assert.deepEqual([said[0].minute, said[0].urgent], [15, true]);
  assert.equal(watch({ loadWatts: 1500, gridOn: true }, { hour: 2, minutes: 30 })[0].urgent, false);
  assert.equal(watch({ loadWatts: 1500, gridOn: false }, { hour: 2, minutes: 10 }).length, 0);
});

test("grid charging by day and weak midday production wait before speaking", () => {
  const charging = watch({ gridOn: true, chargeAmps: 20, batteryVolts: 50, pvWatts: 100 }, { hour: 10, minutes: 60 });
  assert.equal(charging.length, 1);
  assert.equal(charging[0].minute, 20);
  assert.match(charging[0].text, /تشحن البطارية بالنهار \(حوالي 900 واط\)/);
  assert.equal(watch({ gridOn: true, chargeAmps: 20, batteryVolts: 50, pvWatts: 1200 }, { hour: 10, minutes: 60 }).length, 0);

  const weak = watch({ pvWatts: 90, batteryPercent: 55 }, { hour: 12, minutes: 60 });
  assert.equal(weak.length, 1);
  assert.match(weak[0].text, /الإنتاج ضعيف/);
  assert.equal(watch({ pvWatts: 90, batteryPercent: 90 }, { hour: 12, minutes: 60 }).length, 0);
});

test("the morning report once, the weekly report on Sunday evening", () => {
  const history = {
    day: () => ({ seenMinutes: 420, gridMinutes: 120 }),
    days: () => [{ day: "2026-12-05", kwh: 6, seenMinutes: 0, gridMinutes: 0 }],
  };
  const look = (state, hour, readings, day = "2026-12-07") =>
    evaluate(state, { readings, ageMinutes: 0 }, { day, hour, at: 0 }, history);
  let state = look(undefined, 3, { batteryPercent: 70 }).state;
  state = look(state, 5, { batteryPercent: 60 }).state;
  const morning = look(state, 7, { batteryPercent: 65 });
  assert.match(morning.alerts[0].text, /صباح الخير.*65 بالمية، وأوطى شي بالليل وصلت 60.*إجت ساعتين/);
  assert.equal(look(morning.state, 8, { batteryPercent: 66 }).alerts.length, 0);

  const sunday = look(look(undefined, 12, {}, "2026-12-06").state, 19, {}, "2026-12-06");
  assert.match(sunday.alerts[0].text, /^تقرير الأسبوع:/);
  const monday = look(look(undefined, 12, {}).state, 19, {});
  assert.equal(monday.alerts.length, 0);
});

test("hushing from the chat stops the ringing, not the messages or the urgent ones", async () => {
  const mute = { until: 0 };
  const now = () => Date.parse("2026-12-07T10:00:00Z");
  const sent = [];
  const batches = [[], [{ update_id: 2, callback_query: { id: "q", data: "mute", message: { chat: { id: 9 } } } }]];
  const poll = createBot({
    token: "T",
    chatId: "9",
    monitor: {},
    mute,
    now,
    fetchImpl: async (url) => {
      const result = url.endsWith("getUpdates") ? (batches.shift() ?? []) : {};
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    },
  });
  await poll();
  await poll();
  assert.equal(mute.until, now() + 2 * 60 * 60 * 1000);

  let readings = { gridOn: false, batteryPercent: 60 };
  const history = new History();
  const tick = createAlerter({
    monitor: { current: async () => ({ readings, ageMinutes: 0 }) },
    announce: async (text, { silent }) => sent.push(silent),
    history,
    mute,
    now,
  });
  await tick();
  readings = { gridOn: true, batteryPercent: 60 };
  await tick();
  readings = { gridOn: true, batteryPercent: 18 };
  await tick();
  assert.deepEqual(sent, [true, false]);
  assert.equal(history.days().length, 1, "each look is recorded");
});

test("the history buttons answer from what was recorded", async () => {
  const history = new History({ now: () => Date.parse("2026-12-07T08:15:00Z") });
  history.record(sample("10:00", { gridOn: true }));
  history.record(sample("10:10", { gridOn: true }));
  const sent = [];
  const press = (data) => ({ update_id: 3, callback_query: { id: "q", data, message: { chat: { id: 9 } } } });
  const batches = [[], [press("gridhours"), press("week"), press("runtime")]];
  const poll = createBot({
    token: "T",
    chatId: "9",
    history,
    settings: { batteryWh: 10_000 },
    monitor: { current: async () => ({ readings: { batteryPercent: 50, loadWatts: 450 }, ageMinutes: 0 }) },
    now: () => Date.parse("2026-12-07T08:15:00Z"),
    fetchImpl: async (url, init) => {
      if (url.endsWith("sendMessage")) sent.push(JSON.parse(init.body).text);
      const result = url.endsWith("getUpdates") ? (batches.shift() ?? []) : {};
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    },
  });
  await poll();
  await poll();
  assert.match(sent[0], /10 دقايق: من 10:00 ولهلق/);
  assert.match(sent[1], /لسا ما عندي/);
  assert.match(sent[2], /8 ساعات/);
});
