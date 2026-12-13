import assert from "node:assert/strict";
import { test } from "node:test";
import { Monitor, minutesSince } from "../src/monitor.js";
import { createHandler } from "../src/server.js";
import { createSkill } from "../src/skill.js";

const SKILL_ID = "amzn1.ask.skill.test-id";
const ROWS = [
  { title: "Battery capacity", value: "73", unit: "%" },
  { title: "AC output active power", value: "900", unit: "W" },
  { title: "Grid voltage", value: "0", unit: "V" },
];

const envelope = (request, { locale = "en-US", isNew = true, appId = SKILL_ID } = {}) => ({
  version: "1.0",
  session: { new: isNew, sessionId: "s", application: { applicationId: appId }, user: { userId: "u" }, attributes: {} },
  context: { System: { application: { applicationId: appId }, user: { userId: "u" }, device: { deviceId: "d", supportedInterfaces: {} } } },
  request: { requestId: "r", timestamp: new Date().toISOString(), locale, ...request },
});
const intent = (name, opts) => envelope({ type: "IntentRequest", intent: { name, confirmationStatus: "NONE" } }, opts);

const fakeMonitor = (impl) => ({ current: impl ?? (async () => ({ readings: { batteryPercent: 73, loadWatts: 900, gridOn: false }, ageMinutes: 0 })) });

test("a one-shot battery question is answered and the session ends", async () => {
  const out = await createSkill({ monitor: fakeMonitor() }).invoke(intent("BatteryIntent"));
  assert.match(out.response.outputSpeech.ssml, /battery is at 73 percent/);
  assert.equal(out.response.shouldEndSession, true);
});

test("inside a conversation the session stays open", async () => {
  const out = await createSkill({ monitor: fakeMonitor() }).invoke(intent("LoadIntent", { isNew: false }));
  assert.match(out.response.outputSpeech.ssml, /900 watts/);
  assert.notEqual(out.response.shouldEndSession, true);
  assert.ok(out.response.reprompt);
});

test("Arabic locale gets Arabic speech", async () => {
  const out = await createSkill({ monitor: fakeMonitor() }).invoke(intent("GridIntent", { locale: "ar-SA" }));
  assert.match(out.response.outputSpeech.ssml, /قاطعة/);
});

test("an old reading is flagged", async () => {
  const monitor = fakeMonitor(async () => ({ readings: { batteryPercent: 10 }, ageMinutes: 7 }));
  const out = await createSkill({ monitor }).invoke(intent("BatteryIntent"));
  assert.match(out.response.outputSpeech.ssml, /7 minutes old/);
});

test("a reading too old to mean anything is not spoken", async () => {
  const monitor = fakeMonitor(async () => ({ readings: { batteryPercent: 10 }, sampleAge: 300, ageMinutes: 300 }));
  const out = await createSkill({ monitor }).invoke(intent("BatteryIntent"));
  assert.match(out.response.outputSpeech.ssml, /no current information.*5 hours/);
  assert.doesNotMatch(out.response.outputSpeech.ssml, /percent/);
});

test("when the service fails the user hears a plain apology, not silence", async () => {
  const monitor = fakeMonitor(async () => {
    throw new Error("boom");
  });
  const out = await createSkill({ monitor }).invoke(intent("BatteryIntent"));
  assert.match(out.response.outputSpeech.ssml, /no current information.*cannot reach the inverter platform/);
  assert.equal(out.response.shouldEndSession, true);
});

test("launch, help, stop and fallback all speak", async () => {
  const skill = createSkill({ monitor: fakeMonitor() });
  assert.match((await skill.invoke(envelope({ type: "LaunchRequest" }))).response.outputSpeech.ssml, /Inverter monitor/);
  assert.match((await skill.invoke(intent("AMAZON.HelpIntent"))).response.outputSpeech.ssml, /battery level/);
  assert.match((await skill.invoke(intent("AMAZON.StopIntent"))).response.outputSpeech.ssml, /Goodbye/);
  assert.match((await skill.invoke(intent("AMAZON.FallbackIntent"))).response.outputSpeech.ssml, /did not understand/);
});

// ---- monitor -------------------------------------------------------------

test("monitor caches readings and shares one in-flight request", async () => {
  let calls = 0;
  let t = 0;
  const client = {
    listDevices: async () => [{ pn: "p", sn: "s", devcode: 1, devaddr: 1 }],
    lastData: async () => {
      calls += 1;
      return ROWS;
    },
  };
  const monitor = new Monitor({ client, now: () => t });
  const [a, b] = await Promise.all([monitor.current(), monitor.current()]);
  assert.equal(calls, 1);
  assert.equal(a.readings.batteryPercent, 73);
  assert.equal(b.readings.loadWatts, 900);
  t = 10_000;
  await monitor.current();
  assert.equal(calls, 1, "still fresh");
  t = 60_000;
  await monitor.current();
  assert.equal(calls, 2, "expired");
});

test("monitor serves a recent reading through an outage, then gives up", async () => {
  let t = 0;
  let down = false;
  const client = {
    listDevices: async () => [{ pn: "p", sn: "s", devcode: 1, devaddr: 1 }],
    lastData: async () => {
      if (down) throw new Error("down");
      return ROWS;
    },
  };
  const monitor = new Monitor({ client, now: () => t });
  await monitor.current();
  down = true;
  t = 3 * 60_000;
  assert.equal((await monitor.current()).ageMinutes, 3);
  t = 11 * 60_000;
  await assert.rejects(monitor.current());
});

test("monitor picks the configured serial and fails clearly if absent", async () => {
  const devices = [{ sn: "A" }, { sn: "B" }];
  const seen = [];
  const client = { listDevices: async () => devices, lastData: async (d) => (seen.push(d.sn), ROWS) };
  await new Monitor({ client, serial: "B" }).current();
  assert.deepEqual(seen, ["B"]);
  await assert.rejects(new Monitor({ client, serial: "Z" }).current(), /not found/);
});

test("every online inverter is added up; placeholders and offline ones are left out", async () => {
  const seen = [];
  const client = {
    listDevices: async () => [
      { pn: "p", sn: "A", devcode: 5, status: 0 },
      { pn: "p", sn: "B", devcode: 5, status: 0 },
      { pn: "p", sn: "C", devcode: 5, status: 1 },
      { pn: "p", sn: "D", devcode: 0, status: 0 },
    ],
    lastData: async (d) => (seen.push(d.sn), ROWS),
    energyToday: async () => 4.2,
  };
  const { readings, answered } = await new Monitor({ client }).current();
  assert.deepEqual(seen, ["A", "B"]);
  assert.equal(answered, 2);
  assert.equal(readings.loadWatts, 1800);
  assert.equal(readings.energyTodayKwh, 4.2);
});

test("a refused entry is skipped, an outage never gives a partial total, energy is optional", async () => {
  const devices = [{ sn: "A", devcode: 5 }, { sn: "B", devcode: 5 }];
  const withSecond = (failure) => ({
    listDevices: async () => devices,
    lastData: async (d) => {
      if (d.sn === "B") throw failure;
      return ROWS;
    },
    energyToday: async () => {
      throw new Error("no energy");
    },
  });
  const refused = Object.assign(new Error("ERR_FORBIDDEN"), { code: 8 });
  const { readings } = await new Monitor({ client: withSecond(refused) }).current();
  assert.equal(readings.loadWatts, 900);
  assert.equal(readings.energyTodayKwh, undefined);
  await assert.rejects(new Monitor({ client: withSecond(new Error("timeout")) }).current(), /timeout/);
});

test("the age comes from when the sample was taken, in the inverter's time zone", async () => {
  const now = Date.parse("2026-12-07T12:10:00Z"); // 14:10 in Beirut
  assert.equal(minutesSince("2026-12-07 14:05:00", now, "Asia/Beirut"), 5);
  assert.equal(minutesSince("2026-12-07 14:30:00", now, "Asia/Beirut"), null, "a future stamp is not trusted");
  assert.equal(minutesSince(undefined, now, "Asia/Beirut"), null);
  const client = {
    listDevices: async () => [{ sn: "s", devcode: 1 }],
    lastData: async () => [...ROWS, { title: "Timestamp", value: "2026-12-07 14:04:00", unit: "" }],
  };
  assert.equal((await new Monitor({ client, now: () => now }).current()).ageMinutes, 6);
});

// ---- HTTP handler --------------------------------------------------------

function call(handler, { method = "POST", url = "/alexa", body = "" } = {}) {
  return new Promise((resolve) => {
    const listeners = {};
    const req = {
      method,
      url,
      headers: {},
      on(event, fn) {
        listeners[event] = fn;
        return this;
      },
      destroy() {},
    };
    const res = {
      status: 0,
      body: "",
      writeHead(status) {
        this.status = status;
      },
      end(text) {
        this.body = text;
        resolve({ status: this.status, body: text ? JSON.parse(text) : null });
      },
    };
    handler(req, res);
    setImmediate(() => {
      listeners.data?.(Buffer.from(body));
      listeners.end?.();
    });
  });
}

const accept = [{ verify: async () => {} }];
const reject = [{ verify: async () => { throw Object.assign(new Error("Skill request signature verification failed"), { name: "AskSdk.SkillRequestSignatureVerifier Error" }); } }];

test("health check answers without touching the skill", async () => {
  const handler = createHandler({ skill: { invoke: () => assert.fail() }, skillId: SKILL_ID, verifiers: accept });
  assert.deepEqual(await call(handler, { method: "GET", url: "/healthz" }), { status: 200, body: { ok: true } });
  assert.equal((await call(handler, { method: "GET", url: "/alexa" })).status, 404);
});

test("a request for another skill is refused even when properly signed", async () => {
  const skill = createSkill({ monitor: fakeMonitor() });
  const handler = createHandler({ skill, skillId: SKILL_ID, verifiers: accept });
  const bad = await call(handler, { body: JSON.stringify(intent("BatteryIntent", { appId: "amzn1.ask.skill.someone-else" })) });
  assert.equal(bad.status, 403);
  const good = await call(handler, { body: JSON.stringify(intent("BatteryIntent")) });
  assert.equal(good.status, 200);
  assert.match(good.body.response.outputSpeech.ssml, /73 percent/);
});

test("with no skill id configured everything is refused", async () => {
  const handler = createHandler({ skill: createSkill({ monitor: fakeMonitor() }), skillId: "", verifiers: accept });
  assert.equal((await call(handler, { body: JSON.stringify(intent("BatteryIntent")) })).status, 403);
});

test("unsigned requests are rejected by the real Amazon verifiers", async () => {
  const handler = createHandler({ skill: createSkill({ monitor: fakeMonitor() }), skillId: SKILL_ID });
  assert.equal((await call(handler, { body: JSON.stringify(intent("BatteryIntent")) })).status, 400);
});

test("failed signature check and malformed JSON are 400s", async () => {
  const skill = createSkill({ monitor: fakeMonitor() });
  assert.equal((await call(createHandler({ skill, skillId: SKILL_ID, verifiers: reject }), { body: "{}" })).status, 400);
  assert.equal((await call(createHandler({ skill, skillId: SKILL_ID, verifiers: accept }), { body: "not json" })).status, 400);
});

test("oversized bodies are refused and the rate limit holds", async () => {
  const skill = createSkill({ monitor: fakeMonitor() });
  const handler = createHandler({ skill, skillId: SKILL_ID, verifiers: accept, now: () => 0 });
  assert.equal((await call(handler, { body: "x".repeat(130 * 1024) })).status, 413);
  let last;
  for (let i = 0; i < 70; i += 1) last = await call(handler, { body: "{}" });
  assert.equal(last.status, 429);
});
