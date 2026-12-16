// Typed orders: what is understood, and what is then done with invented switches.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBot } from "../src/bot.js";
import { Heaters } from "../src/heaters.js";
import { readOrder } from "../src/order-words.js";
import { houseDevices, Orders } from "../src/orders.js";
import { Plugs } from "../src/plugs.js";

const step = (device, action, after = 0) => ({ device, action, after });
const order = (trigger, steps, night = false) => ({ kind: "order", trigger, night, steps });

test("the owner's own sentences are understood", () => {
  assert.deepEqual(
    readOrder("بس تجي كهربة الدولة شغل غسالة ناسيونال وبعد ساعة شغل السخان الموف"),
    order("gridOn", [step("plug2", "on"), step("heater2", "on", 60)]),
  );
  assert.deepEqual(
    readOrder("بس تجي كهرباء الدولة بالليل شغلي الجلاية وبعد ساعة شغلي السخان الأخضر"),
    order("gridOn", [step("plug3", "on"), step("heater1", "on", 60)], true),
  );
  assert.deepEqual(readOrder("طفّي الجلاية"), order(null, [step("plug3", "off")]));
  assert.deepEqual(readOrder("بعد نص ساعة طفي غسالة فيستل"), order(null, [step("plug1", "off", 30)]));
  assert.deepEqual(readOrder("الجلاية شغلها بعد ٢٠ دقيقة"), order(null, [step("plug3", "on", 20)]));
  assert.deepEqual(readOrder("فيك تشغل الجلاية بعد ساعتين"), order(null, [step("plug3", "on", 120)]));
  assert.deepEqual(readOrder("اذا قطعت الدولة طفي السخان الموف"), order("gridOff", [step("heater2", "off")]));
  assert.deepEqual(readOrder("ألغي الأمر"), { kind: "cancel" });
  assert.deepEqual(readOrder("شو الأوامر؟"), { kind: "list" });
});

test("what is not fully understood switches nothing", () => {
  for (const text of [
    "لا تشغل الجلاية", "ما تطفي السخان الموف", "شغل السخان", "شغل الغسالة",
    "اذا البطارية فوق 80 شغل الجلاية", "بكرا شغل الجلاية", "شغل المكيف", "بس تجي الدولة الجلاية",
  ]) {
    assert.equal(readOrder(text)?.kind, "problem", text);
  }
});

test("chat that is not an order gets no answer", () => {
  for (const text of ["صباح الخير", "الجلاية خربانة", "يعطيك العافية يا معلم"]) assert.equal(readOrder(text), null, text);
});

/** A house with two washers' plugs and two heaters. */
function house({ fail = [] } = {}) {
  const sent = [];
  const make = (key) => async (action) => {
    sent.push(`${key}:${action}`);
    return !fail.includes(`${key}:${action}`);
  };
  const plugs = new Plugs({ plugs: [1, 2, 3].map((id) => ({ id, command: make(`plug${id}`) })) });
  const heaters = new Heaters({ heaters: [{ id: 1, watts: 1200, command: make("green") }, { id: 2, watts: 2000, command: make("purple") }] });
  const orders = new Orders({ devices: houseDevices({ plugs, heaters }) });
  return { sent, orders, plugs, heaters };
}

const at = (minute) => (1000 + minute) * 60_000;

/** One look a minute; `grid(minute)` says whether the grid is there. */
async function run(h, from, to, grid, hour = 12) {
  const said = [];
  for (let m = from; m < to; m++) said.push(...(await h.orders.tick({ gridOn: grid(m) }, { hour, at: at(m) })));
  return said.map((a) => a.text);
}

const WASH = "بس تجي الدولة شغل غسالة ناسيونال وبعد ساعة شغل السخان الموف";

test("the grid order waits switched off, then runs in turn, an hour of grid apart", async () => {
  const h = house();
  const answer = await h.orders.give(readOrder(WASH), { gridOn: false }, { hour: 12, at: at(0) });
  assert.match(answer, /فهمت/);
  assert.deepEqual(h.sent, ["plug2:off", "purple:off"]);
  h.sent.length = 0;
  await run(h, 1, 20, () => false);
  assert.deepEqual(h.sent, []);
  await run(h, 20, 79, () => true);
  assert.deepEqual(h.sent, ["plug2:on"]);
  await run(h, 79, 82, () => true);
  assert.deepEqual(h.sent, ["plug2:on", "green:off", "purple:on"]);
});

test("when the grid goes, what the order switched on goes off and comes back with it", async () => {
  const h = house();
  await h.orders.give(readOrder(WASH), { gridOn: false }, { hour: 12, at: at(0) });
  await run(h, 1, 10, () => true);
  h.sent.length = 0;
  await run(h, 10, 100, () => false);
  assert.deepEqual(h.sent, ["plug2:off"]);
  await run(h, 100, 140, () => true);
  assert.deepEqual(h.sent, ["plug2:off", "plug2:on"], "the hour counts only grid time");
  await run(h, 140, 160, () => true);
  assert.deepEqual(h.sent.slice(2), ["green:off", "purple:on"]);
});

test("six hours after the last step the order ends and the heater is switched off", async () => {
  const h = house();
  await h.orders.give(readOrder(WASH), { gridOn: false }, { hour: 12, at: at(0) });
  await run(h, 1, 440, () => true);
  assert.equal(h.sent.at(-1), "purple:off");
  assert.equal(h.orders.order, null);
});

test("a night order ignores the grid by day", async () => {
  const h = house();
  await h.orders.give(readOrder("بس تجي الدولة بالليل شغل الجلاية"), { gridOn: false }, { hour: 12, at: at(0) });
  h.sent.length = 0;
  await run(h, 1, 10, () => true, 14);
  assert.deepEqual(h.sent, []);
  await run(h, 10, 12, () => true, 22);
  assert.deepEqual(h.sent, ["plug3:on"]);
});

test("cancelled means nothing more happens, and a device not set up refuses the whole order", async () => {
  const h = house();
  await h.orders.give(readOrder(WASH), { gridOn: false }, { hour: 12, at: at(0) });
  h.orders.cancel();
  h.sent.length = 0;
  await run(h, 1, 100, () => true);
  assert.match(await h.orders.give(readOrder("شغل الجلاية وبعد ساعة شغل المفتاح"), { gridOn: true }, { hour: 12, at: at(100) }), /ما نفّذت شي/);
  assert.deepEqual(h.sent, []);
});

test("both heaters at once is refused", async () => {
  const h = house();
  const answer = await h.orders.give(readOrder("شغل السخان الاخضر السخان الموف"), { gridOn: true }, { hour: 12, at: at(0) });
  assert.match(answer, /ما بيشتغلوا سوا/);
  assert.deepEqual(h.sent, []);
});

test("a typed order from the owner's chat is carried out, and from another chat is not", async () => {
  const h = house();
  const write = (chat, id) => [{ update_id: id, message: { chat: { id: chat }, text: "شغلي الجلاية" } }];
  const batches = [[], write(99, 1), write(7, 2)];
  const fetchImpl = async (url) => {
    const result = url.endsWith("getUpdates") ? (batches.shift() ?? []) : {};
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };
  const monitor = { current: async () => ({ readings: { gridOn: true }, sampleAge: 0, ageMinutes: 0 }) };
  const poll = createBot({ token: "T", chatId: "7", monitor, orders: h.orders, fetchImpl });
  await poll();
  await poll();
  assert.deepEqual(h.sent, []);
  await poll();
  assert.deepEqual(h.sent, ["plug3:on"]);
});
