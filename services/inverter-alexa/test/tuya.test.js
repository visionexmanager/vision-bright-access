// The direct switch, against a pretend cloud: every id, key and reply is
// invented and no request leaves the test.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { LoadSwitch } from "../src/load-switch.js";
import { sign, tuyaSwitch } from "../src/tuya.js";

const keys = { accessId: "id", accessSecret: "SECRET", deviceId: "dev" };

function cloud({ status = [{ code: "switch", value: true }], refuse } = {}) {
  const asked = [];
  const logged = [];
  const fetchImpl = async (url, { method, body, headers }) => {
    const path = url.slice("https://openapi.tuyaeu.com".length);
    asked.push({ method, path, body, headers });
    const reply = (result) => ({ status: 200, json: async () => ({ success: true, result }) });
    if (refuse && path.includes(refuse)) return { status: 200, json: async () => ({ success: false, code: 1106 }) };
    if (path.startsWith("/v1.0/token")) return reply({ access_token: "tok", expire_time: 7200 });
    return reply(path.endsWith("/status") ? status : true);
  };
  const device = tuyaSwitch({ ...keys, fetchImpl, now: () => 1_000_000, log: (e) => logged.push(e) });
  return { device, asked, logged };
}

test("nothing exists until all three keys are set", () => {
  for (const missing of Object.keys(keys)) assert.equal(tuyaSwitch({ ...keys, [missing]: "" }), null);
});

test("the signature covers the id, the token, the time and the request", () => {
  const empty = createHash("sha256").update("").digest("hex");
  const expected = createHmac("sha256", "SECRET").update(`idtok5GET\n${empty}\n\n/p`).digest("hex").toUpperCase();
  assert.equal(sign({ accessId: "id", accessSecret: "SECRET", token: "tok", time: "5", method: "GET", path: "/p" }), expected);
});

test("it asks for a token once and commands the switch the device reports", async () => {
  const { device, asked } = cloud({ status: [{ code: "switch_1", value: false }] });
  assert.equal(await device.send("on"), true);
  assert.equal(await device.send("off"), true);
  assert.equal(asked.filter((a) => a.path.startsWith("/v1.0/token")).length, 1);
  const posts = asked.filter((a) => a.method === "POST");
  assert.deepEqual(posts.map((p) => JSON.parse(p.body).commands[0]), [
    { code: "switch_1", value: true },
    { code: "switch_1", value: false },
  ]);
  assert.equal(posts[0].headers.access_token, "tok");
  assert.equal(asked[0].headers.access_token, undefined);
});

test("checking only reads", async () => {
  const { device, asked } = cloud();
  assert.equal(await device.check(), true);
  assert.deepEqual(asked.map((a) => a.method), ["GET", "GET"]);
});

test("a refusal or an unknown device is a failure that logs only a code", async () => {
  for (const options of [{ refuse: "/commands" }, { status: [{ code: "cur_power", value: 10 }] }]) {
    const { device, logged } = cloud(options);
    assert.equal(await device.send("off"), false);
    assert.equal(logged.length, 1);
    assert.doesNotMatch(JSON.stringify(logged), /SECRET|tok|dev/);
  }
});

test("the load switch uses the cloud instead of the links", async () => {
  const { device, asked } = cloud();
  const loadSwitch = new LoadSwitch({ command: device.send, fetchImpl: async () => assert.fail("a link was called") });
  assert.equal(loadSwitch.configured, true);
  assert.equal(await loadSwitch.manual("off"), true);
  assert.equal(JSON.parse(asked.at(-1).body).commands[0].value, false);
});
