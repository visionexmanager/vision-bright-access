import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DessClient, DessError, normalizeLastData } from "../src/dess.js";
import { Monitor } from "../src/monitor.js";

const sha1 = (s) => createHash("sha1").update(s).digest("hex");
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

function scripted(replies) {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const next = replies.shift();
    if (!next) throw new Error("no scripted reply left");
    return next;
  };
  return { fetchImpl, urls };
}

test("sign-in is signed with sha1(password), later calls with secret+token", async () => {
  const { fetchImpl, urls } = scripted([
    json({ err: 0, dat: { token: "TKN", secret: "SEC", expire: 3600 } }),
    json({ err: 0, dat: { plant: [] } }),
  ]);
  const client = new DessClient({ username: "a b", password: "pw", fetchImpl, now: () => 1000 });
  await client.listDevices();

  const auth = new URL(urls[0]);
  const authAction = urls[0].slice(urls[0].indexOf("&action="));
  assert.equal(auth.searchParams.get("sign"), sha1(`1000${sha1("pw")}${authAction}`));
  assert.match(authAction, /usr=a\+b/, "spaces are quote_plus encoded in the signed string");

  const second = new URL(urls[1]);
  const secondAction = urls[1].slice(urls[1].indexOf("&action="));
  assert.equal(second.searchParams.get("token"), "TKN");
  assert.equal(second.searchParams.get("sign"), sha1(`1000SECTKN${secondAction}`));
  assert.ok(!urls[1].includes("pw") && !urls[0].includes("pw="), "password never travels in a URL");
});

test("an expired token is replaced before the next call", async () => {
  let t = 0;
  const { fetchImpl, urls } = scripted([
    json({ err: 0, dat: { token: "T1", secret: "S1", expire: 300 } }),
    json({ err: 0, dat: { plant: [] } }),
    json({ err: 0, dat: { token: "T2", secret: "S2", expire: 300 } }),
    json({ err: 0, dat: { plant: [] } }),
  ]);
  const client = new DessClient({ username: "u", password: "p", fetchImpl, now: () => t });
  await client.listDevices();
  t = 10 * 60 * 1000;
  await client.listDevices();
  assert.equal(urls.filter((u) => u.includes("action=authSource")).length, 2);
});

test("API errors and HTTP failures surface as DessError without the signed URL", async () => {
  const bad = scripted([json({ err: 261, desc: "ERR_PASSWORD_VERIF_FAIL" })]);
  await assert.rejects(
    new DessClient({ username: "u", password: "p", fetchImpl: bad.fetchImpl }).authenticate(),
    (e) => e instanceof DessError && e.code === 261 && e.message === "ERR_PASSWORD_VERIF_FAIL",
  );
  const down = scripted([json({}, 503)]);
  await assert.rejects(
    new DessClient({ username: "u", password: "p", fetchImpl: down.fetchImpl }).authenticate(),
    (e) => e instanceof DessError && !/sign=|salt=/.test(e.message),
  );
  const boom = async () => {
    throw new TypeError("fetch failed https://api.dessmonitor.com/public/?sign=SECRET");
  };
  await assert.rejects(
    new DessClient({ username: "u", password: "p", fetchImpl: boom }).authenticate(),
    (e) => e instanceof DessError && !e.message.includes("SECRET"),
  );
});

test("devices are discovered through plant, collector and device lists", async () => {
  const { fetchImpl } = scripted([
    json({ err: 0, dat: { token: "T", secret: "S", expire: 3600 } }),
    json({ err: 0, dat: { plant: [{ pid: 7 }] } }),
    json({ err: 0, dat: { total: 1, collector: [{ pn: "PN1" }] } }),
    json({ err: 0, dat: { device: [{ sn: "SN0", devcode: 0, devaddr: 1 }, { sn: "SN1", devcode: 2428, devaddr: 1, devtype: "x", status: 0 }] } }),
  ]);
  const devices = await new DessClient({ username: "u", password: "p", fetchImpl }).listDevices();
  assert.equal(devices[0].sn, "SN1", "a real device code sorts ahead of a placeholder");
  assert.equal(devices[0].devcode, 2428);
  assert.equal(devices.length, 2);
});

test("the older device list is used when the platform's own list is empty", async () => {
  const { fetchImpl } = scripted([
    json({ err: 0, dat: { token: "T", secret: "S", expire: 3600 } }),
    json({ err: 0, dat: { plant: [{ pid: 7 }] } }),
    json({ err: 0, dat: { total: 1, collector: [{ pn: "PN1" }] } }),
    json({ err: 0, dat: { device: [] } }),
    json({ err: 0, dat: { dev: [{ sn: "SN1", devcode: 2428, devaddr: 1 }] } }),
  ]);
  const devices = await new DessClient({ username: "u", password: "p", fetchImpl }).listDevices();
  assert.deepEqual(devices.map((d) => d.sn), ["SN1"]);
});

test("today's production adds only the inverters that were read", async () => {
  const { fetchImpl, urls } = scripted([
    json({ err: 0, dat: { token: "T", secret: "S", expire: 3600 } }),
    json({
      err: 0,
      dat: {
        device: [
          { sn: "A", devcode: 5, devaddr: 1, energyToday: "3.5" },
          { sn: "B", devcode: 5, devaddr: 1, energyToday: "2.0" },
          { sn: "A", devcode: 0, devaddr: 1, energyToday: "9" },
        ],
      },
    }),
  ]);
  const client = new DessClient({ username: "u", password: "p", fetchImpl });
  assert.equal(await client.energyToday([{ pn: "P", sn: "A", devcode: 5, devaddr: 1 }]), 3.5);
  assert.match(urls[1], /action=webQueryDeviceEs/);
});

test("parallel calls share one sign-in", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return url.includes("action=authSource")
      ? json({ err: 0, dat: { token: "T", secret: "S", expire: 3600 } })
      : json({ err: 0, dat: { plant: [] } });
  };
  const client = new DessClient({ username: "u", password: "p", fetchImpl });
  await Promise.all([client.listDevices(), client.listDevices()]);
  assert.equal(urls.filter((u) => u.includes("action=authSource")).length, 1);
});

test("last data accepts both response shapes and drops unusable rows", () => {
  assert.deepEqual(normalizeLastData([{ title: " Battery Capacity ", val: "80", unit: "%" }, { val: 1 }, null]), [
    { title: "Battery Capacity", value: "80", unit: "%" },
  ]);
  assert.deepEqual(normalizeLastData({ gts: "x", pars: { bt_: [{ name: "Battery Voltage", val: "52.1", unit: "V" }] } }), [
    { title: "Battery Voltage", value: "52.1", unit: "V" },
  ]);
  assert.deepEqual(normalizeLastData(undefined), []);
});

test("rows named by par are read, with the time of the sample", () => {
  const dat = { gts: "2026-12-12 10:00:00", pars: { bt_: [{ id: "bt_x", par: "Battery Voltage", val: "52.1", unit: "V" }] } };
  assert.deepEqual(normalizeLastData(dat), [
    { title: "Battery Voltage", value: "52.1", unit: "V" },
    { title: "Timestamp", value: "2026-12-12 10:00:00", unit: "" },
  ]);
  assert.deepEqual(normalizeLastData({ gts: "2026-12-12 10:00:00", pars: {} }), []);
});

test("missing credentials are refused up front", () => {
  assert.throws(() => new DessClient({ username: "", password: "x" }), DessError);
  assert.throws(() => new DessClient({ username: "u", password: "p", profile: "nope" }), DessError);
});

test("error text never carries device serial or collector numbers", async () => {
  const { fetchImpl } = scripted([
    json({ err: 0, dat: { token: "TKN", secret: "SEC", expire: 3600 } }),
    json({ err: 12, desc: "ERR_FORMAT_ERROR(pn: QE000000000001, devcode: 0, devaddr: 1, sn: DEV1A2B3C4D5E6F7A8)" }),
    json({ err: 12, desc: "ERR_FORMAT_ERROR(pn: QE000000000001, sn: DEV1A2B3C4D5E6F7A8)" }),
    json({ err: 12, desc: "ERR_NO_RECORD for DEV1A2B3C4D5E6F7A8" }),
  ]);
  const client = new DessClient({ username: "u", password: "p", fetchImpl, now: () => 1000 });
  await assert.rejects(
    client.lastData({ pn: "P", sn: "S", devcode: 0, devaddr: 1 }),
    (error) => error instanceof DessError && !/QE0000|DEV1A2B|sn:/.test(error.message),
  );
});

test("another read action is tried when the first is refused, and remembered", async () => {
  const { fetchImpl, urls } = scripted([
    json({ err: 0, dat: { token: "TKN", secret: "SEC", expire: 3600 } }),
    json({ err: 12, desc: "ERR_FORMAT_ERROR(pn: X)" }),
    json({ err: 0, dat: { pars: { bt_: [{ name: "Battery capacity", val: "80", unit: "%" }] } } }),
    json({ err: 0, dat: {} }), // no sample time to be had
    json({ err: 0, dat: { pars: { bt_: [{ name: "Battery capacity", val: "79", unit: "%" }] } } }),
    json({ err: 0, dat: {} }),
  ]);
  const client = new DessClient({ username: "u", password: "p", fetchImpl, now: () => 1000 });
  const device = { pn: "P", sn: "S", devcode: 0, devaddr: 1 };
  assert.equal((await client.lastData(device)).length, 1);
  assert.equal((await client.lastData(device)).length, 1);
  assert.match(urls[1], /action=queryDeviceLastData/);
  assert.match(urls[2], /action=queryDeviceParsEs/);
  assert.match(urls[4], /action=queryDeviceParsEs/, "the working action is used first next time");
});

test("only the platform's millisecond stamp dates a reading, never its text time", async () => {
  const rows = [{ title: "Timestamp", val: "2026-12-12 08:28:00" }, { title: "Battery Capacity", val: "80", unit: "%" }];
  const gts = String(Date.parse("2026-12-12T00:28:00Z"));
  const device = { pn: "P", sn: "S", devcode: 1, devaddr: 1 };
  const read = async (stamp) => {
    const { fetchImpl } = scripted([
      json({ err: 0, dat: { token: "TKN", secret: "SEC", expire: 3600 } }),
      json({ err: 0, dat: rows }),
      json(stamp),
    ]);
    const client = new DessClient({ username: "u", password: "p", fetchImpl, now: () => 1000 });
    return (await client.lastData(device)).filter((r) => r.title === "Timestamp").map((r) => r.value);
  };
  assert.deepEqual(await read({ err: 0, dat: { gts } }), [gts]);
  assert.deepEqual(await read({ err: 3, desc: "ERR_SYSTEM_EXCEPTION" }), []);
});

test("the par shape is completed from the summary list", async () => {
  const { fetchImpl, urls } = scripted([
    json({ err: 0, dat: { token: "TKN", secret: "SEC", expire: 3600 } }),
    json({ err: 3, desc: "ERR_SYSTEM_EXCEPTION" }),
    json({ err: 0, dat: { parameter: [] } }),
    json({ err: 0, dat: { pars: { bt_: [{ par: "Battery Voltage", val: "52", unit: "V" }] } } }),
    json({ err: 0, dat: { parameter: [{ name: "Battery Voltage", val: "1", unit: "V" }, { name: "Output Active Power", val: "400", unit: "W" }] } }),
  ]);
  const client = new DessClient({ username: "u", password: "p", fetchImpl, now: () => 1000 });
  assert.deepEqual(await client.lastData({ pn: "P", sn: "S", devcode: 1, devaddr: 1 }), [
    { title: "Battery Voltage", value: "52", unit: "V" },
    { title: "Output Active Power", value: "400", unit: "W" },
  ]);
  assert.match(urls[4], /action=queryDeviceParsEs/);
});

test("load in watts is worked out from the percentage, and a millisecond time becomes a clock time", async () => {
  const rows = [
    { title: "AC Output Load", value: "10", unit: "%" },
    { title: "Nonimal Output Active Power", value: "5000", unit: "W" },
    { title: "Timestamp", value: String(Date.parse("2026-12-12T08:00:00Z")), unit: "" },
  ];
  const client = { listDevices: async () => [{ sn: "S", devcode: 1, devaddr: 1, pn: "P", status: 1 }], lastData: async () => rows };
  const { readings, sampleAge } = await new Monitor({ client, now: () => Date.parse("2026-12-12T08:05:00Z") }).current();
  assert.equal(readings.loadWatts, 500);
  assert.equal(readings.sampledAt, "2026-12-12 10:00:00");
  assert.equal(sampleAge, 5);
});
