// Weather estimates, the heavy-load warning and the grid-only group. Every size,
// reading, place and chat here is invented.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAlerter, evaluate, overPanels } from "../src/alerts.js";
import { createBot, describeUpdate, readNewGroup } from "../src/bot.js";
import { GridChat } from "../src/grid-chat.js";
import { advice, forecast, headroom, panelOutput, parseLocation, Weather } from "../src/weather.js";

const DAY = "2026-12-07";
const NEXT = "2026-12-08";

// Strong sun from 9 to 14 today, a dim tomorrow.
function body() {
  const time = [];
  const sun = [];
  const air = [];
  for (const [day, peak] of [[DAY, 800], [NEXT, 200]]) {
    for (let h = 0; h < 24; h += 1) {
      time.push(`${day}T${String(h).padStart(2, "0")}:00`);
      sun.push(h >= 10 && h <= 14 ? peak : 0);
      air.push(15);
    }
  }
  return {
    current: { temperature_2m: 14.6, weather_code: 2, global_tilted_irradiance: 800 },
    hourly: { time, global_tilted_irradiance: sun, temperature_2m: air },
    daily: {
      time: [DAY, NEXT], weather_code: [1, 63], temperature_2m_max: [18, 13], temperature_2m_min: [9, 8],
      precipitation_probability_max: [5, 80],
    },
  };
}

const reply = (json) => ({ ok: true, status: 200, json: async () => json });
const weatherFor = (options = {}) =>
  new Weather({ latitude: 10.123456, longitude: 20.987654, panelWatts: 5000, fetchImpl: async () => reply(body()), ...options });

test("the location is only ever sent rounded, and bad text is refused", () => {
  const weather = weatherFor();
  assert.match(weather.url, /latitude=10\.1&longitude=21\.0&/);
  assert.doesNotMatch(weather.url, /10\.12|20\.98/);
  assert.deepEqual(parseLocation(" 10.5, 20 "), { latitude: 10.5, longitude: 20 });
  for (const bad of ["", "beirut", "200,10", "10"]) assert.equal(parseLocation(bad), null);
});

test("panels give less than their label, and less again when hot", () => {
  assert.equal(panelOutput(5000, 0), 0);
  const cool = panelOutput(5000, 800, 0);
  assert.equal(cool, 3200);
  assert.ok(panelOutput(5000, 800, 35) < cool);
});

test("the forecast names today and tomorrow, with an estimate and advice", async () => {
  const sky = await weatherFor().get();
  const text = forecast(sky, { day: DAY });
  assert.match(text, /الطقس هلق: غيم خفيف، 15 درجة/);
  assert.match(text, /اليوم: غيم خفيف.*تقدير الألواح: حوالي 15 كيلو واط ساعة/);
  assert.match(text, /بكرا: مطر.*احتمال المطر 80 بالمية/);
  assert.match(advice(sky, DAY), /بكرا الإنتاج أضعف/);
  assert.match(forecast(null, { day: DAY }), /ما قدرت جيب الطقس/);
  const noPanels = await weatherFor({ panelWatts: 0 }).get();
  assert.match(forecast(noPanels, { day: DAY }), /ناقصني قدرتها/);
  assert.equal(advice(noPanels, DAY), "");
});

test("an unreachable weather service gives nothing, or the recent forecast", async () => {
  let down = true;
  let now = 0;
  const weather = weatherFor({ now: () => now, fetchImpl: async () => (down ? { ok: false, status: 500 } : reply(body())) });
  assert.equal(await weather.get(), null);
  down = false;
  assert.ok(await weather.get());
  down = true;
  now = 60 * 60_000;
  assert.ok(await weather.get(), "an hour old is still good");
  now = 4 * 60 * 60_000;
  assert.equal(await weather.get(), null);
});

test("how much more can be switched on", async () => {
  const sky = await weatherFor().get();
  const clock = { day: DAY, hour: 9 };
  const spare = headroom({ pvWatts: 2500, loadWatts: 500, batteryPercent: 60 }, sky, { heaterWatts: 1500 }, clock);
  assert.match(spare, /فيك تزيد حوالي 2 كيلو واط/);
  assert.match(spare, /السخان بيمشي على الشمس/);
  assert.match(spare, /أحسن وقت للسخان اليوم: من 9 الصبح لـ2 الضهر/);
  // A full battery hides what the panels could give; the weather fills it in.
  const full = headroom({ pvWatts: 500, loadWatts: 450, batteryPercent: 100 }, sky, {}, clock);
  assert.match(full, /حسب الطقس الألواح فيها تعطي/);
  const draining = headroom({ pvWatts: 900, loadWatts: 2000, dischargeAmps: 20, batteryPercent: 70 }, null, {}, clock);
  assert.match(draining, /ما في فايض/);
  const late = headroom({ pvWatts: 100, loadWatts: 300 }, sky, { heaterWatts: 1500 }, { day: DAY, hour: 16 });
  assert.match(late, /اليوم وبكرا ما في ساعة/);
});

test("the heavy-load warning needs a heavy load that the panels are not carrying", () => {
  const draining = { pvWatts: 900, loadWatts: 2000, dischargeAmps: 22, batteryVolts: 52, batteryPercent: 70 };
  assert.deepEqual([overPanels(draining, 12).urgent, /من البطارية/.test(overPanels(draining, 12).text)], [true, true]);
  const close = overPanels({ pvWatts: 2000, loadWatts: 1800, batteryPercent: 60, chargeAmps: 2, batteryVolts: 52 }, 12);
  assert.match(close.text, /قرّب من/);
  assert.equal(close.urgent, false);
  // A full battery: production only follows the load, so nothing is wrong.
  assert.equal(overPanels({ pvWatts: 1500, loadWatts: 1450, batteryPercent: 100 }, 12), null);
  assert.equal(overPanels({ pvWatts: 100, loadWatts: 500, dischargeAmps: 8, batteryVolts: 52 }, 12), null, "not a heavy load");
  assert.equal(overPanels(draining, 21), null, "no panels to compare with at night");
});

test("the warning waits, is said once, and again only after a clear spell", () => {
  const heavy = { readings: { pvWatts: 900, loadWatts: 2000, dischargeAmps: 22, batteryVolts: 52 }, ageMinutes: 0 };
  const light = { readings: { pvWatts: 900, loadWatts: 300 }, ageMinutes: 0 };
  let state;
  const at = (minute, view) => {
    const result = evaluate(state, view, { day: DAY, hour: 12, at: minute * 60_000 });
    state = result.state;
    return result.alerts.some((a) => /المصروف أعلى/.test(a.text));
  };
  assert.deepEqual(
    [at(0, heavy), at(3, heavy), at(5, heavy), at(9, heavy), at(10, light), at(12, heavy), at(17, heavy)],
    [false, false, true, false, false, false, false],
  );
  assert.deepEqual([at(20, light), at(36, light), at(37, heavy), at(42, heavy)], [false, false, false, true]);
});

test("only grid news goes to the grid group, and its failure repeats nothing", async () => {
  const mine = [];
  const theirs = [];
  let readings = { gridOn: false, batteryPercent: 60 };
  let broken = false;
  const tick = createAlerter({
    monitor: { current: async () => ({ readings, ageMinutes: 0 }) },
    announce: async (text) => void mine.push(text),
    announceGrid: async (text) => {
      if (broken) throw new Error("refused");
      theirs.push(text);
    },
    now: () => Date.parse("2026-12-07T10:00:00Z"),
  });
  await tick();
  readings = { gridOn: true, batteryPercent: 18 };
  await tick();
  assert.deepEqual(theirs, ["إجت كهربا الدولة."]);
  assert.match(mine[0], /البطارية على 18/);
  broken = true;
  readings = { gridOn: false, batteryPercent: 18 };
  await tick();
  await tick();
  assert.equal(mine.length, 2);
});

const OWNER = "-500";
const GRID = "-900";
const added = (id = -900) => ({
  my_chat_member: { chat: { id, type: "group", title: "كهربا" }, old_chat_member: { status: "left" }, new_chat_member: { status: "member" } },
});
const press = (data, id) => ({ callback_query: { id: "q", data, message: { chat: { id: Number(id), type: "group" } } } });

function bot(batches, gridChat = new GridChat()) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    const method = url.split("/").at(-1);
    const sentBody = JSON.parse(init.body);
    if (method === "sendMessage") sent.push(sentBody);
    const result = method === "getUpdates" ? (batches.shift() ?? []).map((u, i) => ({ update_id: i + 1, ...u })) : {};
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };
  const monitor = { current: async () => ({ readings: { gridOn: true, gridVolts: 220, batteryPercent: 64 }, ageMinutes: 0 }) };
  const poll = createBot({ token: "T", chatId: OWNER, monitor, gridChat, fetchImpl });
  return { poll, sent, gridChat, run: async () => { for (let i = 0; i < 2; i += 1) await poll(); } };
}

test("a new group becomes the grid group only when the owner's chat says yes", async () => {
  const { sent, gridChat, run } = bot([[], [added(), press(`gridyes:${GRID}`, GRID)]]);
  await run();
  assert.equal(gridChat.id, "", "a yes from the new group itself counts for nothing");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, OWNER);
  assert.deepEqual(sent[0].reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`gridyes:${GRID}`, "gridno"]);
});

test("once chosen, the grid group learns about the grid and nothing else", async () => {
  const batches = [
    [],
    [added()],
    [press(`gridyes:${GRID}`, OWNER)],
    [press("grid", GRID), press("battery", GRID), press("status", GRID), press("mute", GRID)],
  ];
  const { sent, gridChat, poll } = bot(batches);
  for (let i = 0; i < 4; i += 1) await poll();
  assert.equal(gridChat.id, GRID);
  const toGrid = sent.filter((m) => m.chat_id === GRID);
  assert.equal(toGrid.length, 2, "the welcome and one answer");
  assert.equal(toGrid[1].text, "كهربا الدولة موجودة.");
  assert.ok(toGrid.every((m) => m.reply_markup.inline_keyboard.flat().every((b) => /^grid/.test(b.callback_data))));
  assert.doesNotMatch(toGrid.map((m) => m.text).join(" "), /بطارية|64|الشمس/);
});

test("a stranger's chat and an old request change nothing; removal forgets the group", async () => {
  assert.equal(readNewGroup({ message: { text: "/grid", chat: { id: 7, type: "private" } } }, OWNER), null);
  assert.equal(readNewGroup({ message: { text: "/grid", chat: { id: -500, type: "group" } } }, OWNER), null);
  assert.deepEqual(readNewGroup({ message: { text: "/grid@bot", chat: { id: -900, type: "group", title: "x" } } }, OWNER), { id: GRID, title: "x" });

  const dir = mkdtempSync(join(tmpdir(), "grid-"));
  try {
    const file = join(dir, "grid-chat.json");
    const stale = bot([[], [press("gridyes:-1", OWNER)]], new GridChat({ file }));
    await stale.run();
    assert.equal(stale.gridChat.id, "");
    stale.gridChat.set(GRID);
    assert.equal(new GridChat({ file }).id, GRID, "remembered after a restart");
    const gone = bot(
      [[], [{ my_chat_member: { chat: { id: -900, type: "group" }, old_chat_member: { status: "member" }, new_chat_member: { status: "left" } } }]],
      new GridChat({ file }),
    );
    await gone.run();
    assert.equal(new GridChat({ file }).id, "");
    assert.equal(gone.sent[0].chat_id, OWNER);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the log says what arrived and from what sort of chat, never who or what", () => {
  const stranger = { message: { text: "/menu secret words", chat: { id: 12345, type: "private", first_name: "Name" } } };
  const line = describeUpdate(stranger, [OWNER, ""]);
  assert.deepEqual(line, { event: "update", kind: "message", from: "other", chat: "private" });
  assert.deepEqual(describeUpdate(press("battery", OWNER), [OWNER]), { event: "update", kind: "button", from: "known", chat: "group" });
});
