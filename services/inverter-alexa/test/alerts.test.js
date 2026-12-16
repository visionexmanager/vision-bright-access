import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAlerter, evaluate } from "../src/alerts.js";
import { pickChat, telegram } from "../src/telegram.js";

const noon = { day: "2026-12-07", hour: 12 };
const view = (readings, ageMinutes = 0) => ({ readings, ageMinutes });
const texts = (result) => result.alerts.map((a) => a.text).join(" ");

// Feed readings one after another, collecting what was said at each step.
function run(sequence, clock = noon) {
  let state;
  return sequence.map((readings) => {
    const result = evaluate(state, view(readings), clock);
    state = result.state;
    return texts(result);
  });
}

test("grid changes are said once, and starting up says nothing", () => {
  const said = run([{ gridOn: false }, { gridOn: true }, { gridOn: true }, { gridOn: false }]);
  assert.deepEqual(said, ["", "إجت كهربا الدولة.", "", "قطعت كهربا الدولة."]);
});

test("battery steps are said once each, and again only after recovering", () => {
  const said = run([60, 50, 49, 20, 22, 19, 5, 4, 30, 18].map((batteryPercent) => ({ batteryPercent })));
  assert.equal(said[0], "");
  assert.match(said[1], /صارت على 50/);
  assert.equal(said[2], "");
  assert.match(said[3], /انتبه: البطارية على 20/);
  assert.equal(said[4], "");
  assert.equal(said[5], "", "a small wobble does not repeat it");
  assert.match(said[6], /تحذير: البطارية على 5/);
  assert.equal(said[7], "");
  assert.equal(said[8], "");
  assert.match(said[9], /البطارية على 18/);
});

test("a battery already low at start-up is said", () => {
  assert.match(run([{ batteryPercent: 12 }])[0], /البطارية على 12/);
});

test("full battery, heavy load, fault and the evening summary", () => {
  const full = run([{ batteryPercent: 80, pvWatts: 900 }, { batteryPercent: 100, pvWatts: 300 }, { batteryPercent: 100, pvWatts: 300 }]);
  assert.match(full[1], /السخان/);
  assert.equal(full[2], "");
  const load = run([{ loadPercent: 20 }, { loadPercent: 90 }, { loadPercent: 80 }, { loadPercent: 50 }, { loadPercent: 88 }]);
  assert.deepEqual(load.map(Boolean), [false, true, false, false, true]);
  assert.match(run([{ mode: "Line Mode" }, { mode: "Fault Mode" }])[1], /عطل/);

  const before = evaluate(undefined, view({ energyTodayKwh: 5 }), noon).state;
  const evening = evaluate(before, view({ energyTodayKwh: 7.44, batteryPercent: 70 }), { day: noon.day, hour: 19 });
  assert.match(texts(evening), /7\.4 كيلو واط ساعة، والبطارية على 70/);
});

test("old readings raise only the silent-inverter alert", () => {
  const start = evaluate(undefined, view({ gridOn: false }), noon).state;
  const silent = evaluate(start, view({ gridOn: true }, 45), noon);
  assert.match(texts(silent), /مقطوعة.*ما بعت شي للمنصة/);
  assert.doesNotMatch(texts(silent), /إجت/);
  assert.equal(texts(evaluate(silent.state, view({ gridOn: true }, 50), noon)), "");
});

function harness(at = "2026-12-07T10:00:00Z") {
  const said = [];
  const box = { readings: { gridOn: false, batteryPercent: 60 }, now: Date.parse(at), fail: false, down: false, silent: [] };
  const tick = createAlerter({
    monitor: {
      current: async () => {
        if (box.down) throw new Error("down");
        return view(box.readings);
      },
    },
    announce: async (text, { silent }) => {
      if (box.fail) throw new Error("refused");
      said.push(text);
      box.silent.push(silent);
    },
    now: () => box.now,
  });
  return { box, said, tick };
}

test("at night an alert that can wait arrives without ringing; an urgent one rings", async () => {
  const { box, said, tick } = harness("2026-12-07T01:00:00Z"); // 03:00 in Beirut
  await tick();
  box.readings = { gridOn: true, batteryPercent: 60 };
  await tick();
  box.readings = { gridOn: true, batteryPercent: 18 };
  await tick();
  assert.equal(said.length, 2);
  assert.deepEqual(box.silent, [true, false]);
});

test("a failed announcement is tried again, three times at most", async () => {
  const { box, said, tick } = harness();
  await tick();
  box.readings = { gridOn: true };
  box.fail = true;
  await tick();
  box.fail = false;
  await tick();
  assert.deepEqual(said, ["إجت كهربا الدولة."]);
  box.readings = { gridOn: false };
  box.fail = true;
  await tick();
  await tick();
  await tick();
  box.fail = false;
  await tick();
  assert.equal(said.length, 1, "given up on");
});

test("an unreachable platform is announced after half an hour", async () => {
  const { box, said, tick } = harness();
  await tick();
  box.down = true;
  await tick();
  assert.equal(said.length, 0);
  box.now += 31 * 60_000;
  await tick();
  await tick();
  assert.equal(said.length, 1);
  assert.match(said[0], /مقطوعة.*ما عم اقدر أوصل/);
});

test("a message goes to the owner's chat, and no failure ever shows the token", async () => {
  const calls = [];
  const send = telegram({
    token: "SECRET-TOKEN",
    chatId: "42",
    fetchImpl: async (url, init) => (calls.push({ url, init }), { ok: true, status: 200, json: async () => ({ ok: true }) }),
  });
  await send("مرحبا", { silent: true });
  assert.match(calls[0].url, /\/sendMessage$/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { chat_id: "42", text: "مرحبا", disable_notification: true });

  for (const fetchImpl of [
    async () => ({ ok: false, status: 401, json: async () => ({ ok: false }) }),
    async (url) => {
      throw new TypeError(`fetch failed ${url}`);
    },
  ]) {
    await assert.rejects(telegram({ token: "SECRET-TOKEN", chatId: "42", fetchImpl })("x"), (e) => !e.message.includes("SECRET-TOKEN"));
  }
});

test("setup prefers the group the bot is in, and forgets one it was removed from", () => {
  const me = { id: 1, type: "private", first_name: "A" };
  const home = { id: -5, type: "group", title: "البيت" };
  const joined = { my_chat_member: { chat: home, new_chat_member: { status: "member" } } };
  const left = { my_chat_member: { chat: home, new_chat_member: { status: "left" } } };
  assert.equal(pickChat([]), undefined);
  assert.equal(pickChat([{ message: { chat: me } }]), me);
  assert.equal(pickChat([{ message: { chat: me } }, joined, { message: { chat: me } }]), home);
  assert.equal(pickChat([{ message: { chat: me } }, joined, left, { message: { chat: home, left_chat_member: {} } }]), me);
});

test("the grid coming while the service restarts is still told, to the owner and the grid group", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "alerts-")), "alerts.json");
  const owner = [];
  const group = [];
  let gridOn = false;
  const start = () =>
    createAlerter({
      monitor: { current: async () => ({ readings: { gridOn }, sampleAge: 0, ageMinutes: 0 }) },
      announce: async (text) => owner.push(text),
      announceGrid: async (text) => group.push(text),
      file,
    });
  await start()();
  gridOn = true;
  await start()();
  assert.deepEqual(group, ["إجت كهربا الدولة."]);
  assert.ok(owner.includes("إجت كهربا الدولة."));
  await start()();
  assert.equal(group.length, 1, "said once");
});
