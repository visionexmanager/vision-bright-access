// Emergency calls, with invented names and readings; no request leaves the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAlerter, evaluate } from "../src/alerts.js";
import { createBot } from "../src/bot.js";
import { caller } from "../src/call.js";

function rig() {
  const urls = [];
  const logged = [];
  const clock = { at: 0 };
  const ring = caller({
    user: "@someone",
    fetchImpl: async (url) => (urls.push(url), { ok: true }),
    now: () => clock.at,
    log: (e) => logged.push(e),
  });
  return { ring, urls, logged, clock };
}

test("there is no caller without a valid user", () => {
  for (const user of ["", "someone", "@a b", "123"]) assert.equal(caller({ user }), null);
});

test("one call in ten minutes, a test any time, and no name in the log", async () => {
  const { ring, urls, logged, clock } = rig();
  assert.equal(await ring(), true);
  assert.equal(await ring(), false);
  assert.equal(await ring(true), true);
  clock.at = 11 * 60_000;
  assert.equal(await ring(), true);
  assert.equal(urls.length, 3);
  const url = new URL(urls[0]);
  assert.equal(url.protocol, "https:");
  assert.equal(url.searchParams.get("user"), "@someone");
  assert.doesNotMatch(url.searchParams.get("text"), /\d/);
  assert.doesNotMatch(JSON.stringify(logged), /someone/);
});

test("a low battery calls; the grid coming and going does not", () => {
  const look = (before, readings) => evaluate(before, { readings, ageMinutes: 0 }, { day: "2026-12-11", hour: 12 });
  const start = look(undefined, { batteryPercent: 60, gridOn: false });
  assert.equal(look(start.state, { batteryPercent: 60, gridOn: true }).alerts.some((a) => a.call), false);
  assert.equal(look(start.state, { batteryPercent: 18, gridOn: false }).alerts.some((a) => a.call), true);
});

test("the alerter rings even when Telegram is down", async () => {
  let rang = 0;
  const tick = createAlerter({
    monitor: { current: async () => ({ readings: { batteryPercent: 4 }, ageMinutes: 0 }) },
    announce: async () => { throw new Error("down"); },
    ring: async () => { rang += 1; },
  });
  await tick();
  assert.equal(rang, 1);
});

test("the owner's button asks for a test call", async () => {
  const sent = [];
  const rang = [];
  const updates = [{ update_id: 1, callback_query: { id: "q", data: "calltest", message: { chat: { id: 7 } } } }];
  const round = createBot({
    token: "t", chatId: "7", monitor: {}, ring: async (test) => rang.push(test),
    fetchImpl: async (url, { body }) => {
      sent.push(JSON.parse(body));
      return { ok: true, json: async () => ({ ok: true, result: url.endsWith("getUpdates") ? updates : true }) };
    },
  });
  await round();
  await round();
  assert.ok(rang.length >= 1 && rang.every((t) => t === true));
});

test("a refusal hidden in a 200 answer is not counted as a call", async () => {
  const logged = [];
  const ring = caller({
    user: "@someone",
    fetchImpl: async () => ({ ok: true, text: async () => "Warning! User not authorized." }),
    log: (e) => logged.push(e),
  });
  assert.equal(await ring(true), false);
  assert.deepEqual(logged, [{ event: "call", ok: false, why: "not_authorized", attempt: 1 }]);
});

test("a flooded service is tried again, and gives up after four tries", async () => {
  const flood = "<b>Error:<b> FLOOD - Too many users making calls at this time. This call was skipped.";
  for (const [answers, expected, tries] of [[[flood, flood, "Starting Telegram Audio Call."], true, 3], [[flood, flood, flood, flood, flood], false, 4]]) {
    let n = 0;
    const logged = [];
    const waits = [];
    const ring = caller({
      user: "@someone",
      fetchImpl: async () => ({ ok: true, text: async () => answers[n++] }),
      log: (e) => logged.push(e),
      wait: async (ms) => waits.push(ms),
    });
    assert.equal(await ring(true), expected);
    assert.equal(n, tries);
    assert.equal(waits.length, tries - 1);
    assert.ok(JSON.stringify(logged).includes('"why":"busy"'));
  }
});

test("an error page that is not a flood is also a failure, and the retry waits past the 65 seconds", async () => {
  const tooSoon = "ERROR: Two calls to the same user within 65 seconds is not allowed.";
  let n = 0;
  const waits = [];
  const ring = caller({
    user: "@someone",
    fetchImpl: async () => ({ ok: true, text: async () => (n++ === 0 ? tooSoon : "Starting Telegram Audio Call.") }),
    wait: async (ms) => waits.push(ms),
  });
  assert.equal(await ring(true), true);
  assert.deepEqual(waits.map((ms) => ms > 65_000), [true]);
  const ring2 = caller({ user: "@someone", fetchImpl: async () => ({ ok: true, text: async () => "<br>ERROR: something new" }), wait: async () => {} });
  assert.equal(await ring2(true), false);
});
