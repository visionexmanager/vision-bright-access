import assert from "node:assert/strict";
import { test } from "node:test";
import { BatteryEstimator } from "../src/battery.js";
import { createBot, readBatterySync } from "../src/bot.js";
import { Monitor } from "../src/monitor.js";

const WH = 12_500; // five 2.5 kWh batteries
const sample = (time, over = {}) => ({
  sampledAt: `2026-12-09 ${time}`,
  batteryPercent: 100, // what the inverter says, always
  batteryVolts: 25,
  chargeAmps: 0,
  dischargeAmps: 0,
  ...over,
});
const at = (readings, estimator) => estimator.apply({ ...readings });

test("until the owner gives the BMS number the inverter's value is left alone", () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  const out = at(sample("10:00:00", { dischargeAmps: 40 }), estimator);
  assert.equal(out.batteryPercent, 100);
  assert.equal(out.batteryEstimated, undefined);
});

test("without a battery size there is nothing to count against", () => {
  const estimator = new BatteryEstimator({ batteryWh: 0 });
  estimator.calibrate(93);
  assert.equal(estimator.enabled, false);
  assert.equal(at(sample("10:00:00"), estimator).batteryPercent, 100);
});

test("after calibration the percentage follows what flows in and out", () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  estimator.calibrate(93);
  assert.equal(at(sample("10:00:00"), estimator).batteryPercent, 93);

  // 40 A at 25 V for ten minutes is 166.7 Wh = 1.33 % of the bank.
  const drained = at(sample("10:10:00", { dischargeAmps: 40 }), estimator);
  assert.ok(Math.abs(drained.batteryPercent - (93 - 0.67)) < 0.1, `${drained.batteryPercent}`);
  assert.equal(drained.inverterBatteryPercent, 100);
  assert.equal(drained.batteryEstimated, true);

  // Charging adds, with a small loss.
  // (Each step uses the average of the flow before and after it.)
  at(sample("10:20:00", { chargeAmps: 40 }), estimator);
  const before = estimator.data.percent;
  const charged = at(sample("10:30:00", { chargeAmps: 40 }), estimator);
  assert.ok(charged.batteryPercent > before);
});

test("the same sample is counted once, and the value stays between 0 and 100", () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  estimator.calibrate(50);
  at(sample("10:00:00", { dischargeAmps: 40 }), estimator);
  const first = at(sample("10:05:00", { dischargeAmps: 40 }), estimator).batteryPercent;
  assert.equal(at(sample("10:05:00", { dischargeAmps: 40 }), estimator).batteryPercent, first);

  const full = new BatteryEstimator({ batteryWh: WH });
  full.calibrate(99.9);
  at(sample("10:00:00", { chargeAmps: 200 }), full);
  assert.equal(at(sample("10:10:00", { chargeAmps: 200 }), full).batteryPercent, 100);
});

test("a long hole is not counted, and a sample that cannot say changes nothing", () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  estimator.calibrate(80);
  at(sample("10:00:00", { dischargeAmps: 40 }), estimator);
  assert.equal(at(sample("12:00:00", { dischargeAmps: 40 }), estimator).batteryPercent, 80);

  const blank = at({ sampledAt: "2026-12-09 12:05:00", batteryPercent: 100 }, estimator);
  assert.equal(blank.batteryPercent, 80);
});

test("the estimate survives a restart", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const file = join(mkdtempSync(join(tmpdir(), "battery-")), "battery.json");
  const one = new BatteryEstimator({ file, batteryWh: WH });
  one.calibrate(71);
  at(sample("10:00:00"), one);
  const two = new BatteryEstimator({ file, batteryWh: WH });
  assert.equal(two.calibrated, true);
  assert.equal(at(sample("10:01:00"), two).batteryPercent, 71);
});

test("calibrating reports what the estimate had drifted to", () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  assert.deepEqual(estimator.calibrate(90), { before: null, after: 90 });
  assert.deepEqual(estimator.calibrate(84.5), { before: 90, after: 84.5 });
  assert.equal(estimator.calibrate(140).after, 100);
});

test("the monitor hands every reader the counted value", async () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  estimator.calibrate(88);
  const rows = [
    { title: "Battery Capacity", value: "100", unit: "%" },
    { title: "Battery Voltage", value: "25.2", unit: "V" },
    { title: "Battery Charging Current", value: "0", unit: "A" },
    { title: "Battery Discharge Current", value: "0", unit: "A" },
    { title: "Timestamp", value: "2026-12-09 10:00:00", unit: "" },
  ];
  const client = { listDevices: async () => [{ sn: "S", devcode: 1, devaddr: 1, pn: "P", status: 0 }], lastData: async () => rows };
  const { readings } = await new Monitor({ client, battery: estimator }).current();
  assert.equal(readings.batteryPercent, 88);
  assert.equal(readings.inverterBatteryPercent, 100);
});

test("/bms is read only from the owner's chat, with Arabic digits too", () => {
  const say = (text, id = 5) => ({ message: { text, chat: { id } } });
  assert.deepEqual(readBatterySync(say("/bms 93"), "5"), { ask: false, percent: 93 });
  assert.deepEqual(readBatterySync(say("/bms@my_bot 93%"), "5"), { ask: false, percent: 93 });
  assert.deepEqual(readBatterySync(say("/bms ٩٣"), "5"), { ask: false, percent: 93 });
  assert.deepEqual(readBatterySync(say("/bms 87,5"), "5"), { ask: false, percent: 87.5 });
  assert.deepEqual(readBatterySync(say("/bms 74 82"), "5"), { ask: false, percent: 78, parts: [74, 82] });
  assert.deepEqual(readBatterySync(say("/bms ٧٤ 81,5%"), "5"), { ask: false, percent: 77.8, parts: [74, 81.5] });
  assert.deepEqual(readBatterySync(say("/bms 74 82 90"), "5"), { ask: false, percent: null });
  assert.deepEqual(readBatterySync(say("/bms 74 كتير"), "5"), { ask: false, percent: null });
  assert.deepEqual(readBatterySync(say("/bms 74 130"), "5"), { ask: false, percent: null });
  assert.deepEqual(readBatterySync(say("/bms"), "5"), { ask: true });
  assert.deepEqual(readBatterySync(say("/bms 130"), "5"), { ask: false, percent: null });
  assert.deepEqual(readBatterySync(say("/bms كتير"), "5"), { ask: false, percent: null });
  assert.equal(readBatterySync(say("/bms 93", 999), "5"), null);
  assert.equal(readBatterySync(say("/bmsx 93"), "5"), null);
  assert.equal(readBatterySync(say("93"), "5"), null);
});

test("the chat can set and ask for the battery number", async () => {
  const estimator = new BatteryEstimator({ batteryWh: WH });
  const monitor = { current: async () => ({ readings: { batteryPercent: 100 }, ageMinutes: 0 }) };
  const batches = [[], [{ update_id: 2, message: { text: "/bms", chat: { id: 5 } } }, { update_id: 3, message: { text: "/bms 93", chat: { id: 5 } } },
    { update_id: 4, message: { text: "/bms 91", chat: { id: 5 } } }]];
  const sent = [];
  const fetchImpl = async (url, init) => {
    const method = url.split("/").at(-1);
    if (method === "sendMessage") sent.push(JSON.parse(init.body).text);
    return { ok: true, status: 200, json: async () => ({ ok: true, result: method === "getUpdates" ? (batches.shift() ?? []) : {} }) };
  };
  const poll = createBot({ token: "T", chatId: "5", monitor, battery: estimator, fetchImpl });
  await poll();
  await poll();
  assert.match(sent[0], /لسا ما ضبطت.*الإنفيرتر بيقول 100/);
  assert.match(sent[1], /ضبطت البطارية على 93 بالمية/);
  assert.match(sent[2], /ضبطتها على 91 بالمية.*تقديري كان 93/);
  assert.equal(estimator.data.percent, 91);
});
