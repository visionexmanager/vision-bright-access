import assert from "node:assert/strict";
import { test } from "node:test";
import { createBot, KEYBOARD, readQuestion } from "../src/bot.js";

const CHAT = "-500";
const press = (data, id = -500) => ({ update_id: 1, callback_query: { id: "q", data, message: { chat: { id } } } });
const say = (text, id = -500) => ({ update_id: 1, message: { text, chat: { id } } });

test("only questions from the configured chat are heard", () => {
  assert.deepEqual(readQuestion(press("battery"), CHAT), { topic: "battery", queryId: "q" });
  assert.deepEqual(readQuestion(say("/status@some_bot"), CHAT), { topic: "status", queryId: undefined });
  assert.equal(readQuestion(say("/start"), CHAT).topic, "menu");
  assert.equal(readQuestion(press("battery", 999), CHAT), null);
  assert.equal(readQuestion(say("/status", 999), CHAT), null);
  assert.equal(readQuestion(say("صباح الخير"), CHAT), null);
  assert.equal(readQuestion(press("constructor"), CHAT), null);
  assert.equal(readQuestion({ my_chat_member: {} }, CHAT), null);
});

test("every button asks something the bot understands", () => {
  const all = KEYBOARD.inline_keyboard.flat();
  assert.equal(all.length, 32);
  for (const { callback_data } of all) assert.ok(readQuestion(press(callback_data), CHAT), callback_data);
});

function harness(batches, monitor) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const method = url.split("/").at(-1);
    calls.push({ method, body: JSON.parse(init.body) });
    const result = method === "getUpdates" ? (batches.shift() ?? []) : {};
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };
  const poll = createBot({ token: "T", chatId: CHAT, monitor, fetchImpl });
  return { poll, calls, sent: () => calls.filter((c) => c.method === "sendMessage").map((c) => c.body) };
}

test("a button is answered with a notification and the buttons again; old presses are not", async () => {
  const monitor = { current: async () => ({ readings: { batteryPercent: 64 }, ageMinutes: 3 }) };
  const old = { ...press("battery"), update_id: 7 };
  const { poll, calls, sent } = harness([[old], [{ ...press("battery"), update_id: 8 }, say("/battery", 999)]], monitor);
  await poll();
  assert.equal(sent().length, 0, "asked before the service started");
  await poll();
  assert.equal(calls.filter((c) => c.method === "getUpdates")[1].body.offset, 8);
  assert.equal(sent().length, 1);
  assert.equal(sent()[0].chat_id, CHAT);
  assert.match(sent()[0].text, /البطارية على 64 بالمية.*3 دقايق/);
  assert.equal(sent()[0].disable_notification, false);
  assert.deepEqual(sent()[0].reply_markup, KEYBOARD);
  assert.ok(calls.some((c) => c.method === "answerCallbackQuery"));
});

test("old or undated readings are never told: only that there is nothing, and why", async () => {
  const readings = { batteryPercent: 64, loadWatts: 900, pvWatts: 1200, gridOn: true };
  for (const [view, why] of [
    [{ readings, sampleAge: 2088, ageMinutes: 2088 }, /من 34 ساعة/],
    [{ readings, sampleAge: null, ageMinutes: 0 }, /إمتى انأخدت/],
  ]) {
    const { poll, sent } = harness([[], [press("status"), press("battery"), press("grid")]], { current: async () => view });
    await poll();
    await poll();
    assert.equal(sent().length, 3);
    for (const { text } of sent()) {
      assert.match(text, /ما عندي معلومات هلق/);
      assert.match(text, why);
      assert.doesNotMatch(text, /بالمية|واط|الدولة/);
    }
  }
});

test("the heaters status button answers from the heaters, or says they are not set", async () => {
  const monitor = { current: async () => ({ readings: {}, ageMinutes: 0 }) };
  const ask = async (heaters) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const method = url.split("/").at(-1);
      calls.push({ method, body: JSON.parse(init.body) });
      const result = method === "getUpdates" ? (calls.length === 1 ? [] : [press("heatstatus")]) : {};
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    };
    const poll = createBot({ token: "T", chatId: CHAT, monitor, heaters, fetchImpl });
    await poll();
    await poll();
    return calls.filter((c) => c.method === "sendMessage").map((c) => c.body.text);
  };
  assert.deepEqual(await ask({ describe: () => "إدارة السخانات شغّالة." }), ["إدارة السخانات شغّالة."]);
  assert.deepEqual(await ask(undefined), ["السخانات مش مضبوطة بعد."]);
});

test("when the inverter cannot be reached the chat is told", async () => {
  const monitor = {
    current: async () => {
      throw new Error("down");
    },
  };
  const { poll, sent } = harness([[], [press("status")]], monitor);
  await poll();
  await poll();
  assert.match(sent()[0].text, /ما عندي معلومات هلق.*ما عم اقدر أوصل/);
});
