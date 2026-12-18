import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gapOf, Monitor } from "../src/monitor.js";

const START = Date.parse("2026-12-16T14:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A platform whose newest sample time, and the clock, are set by the test. */
function platform({ file } = {}) {
  const state = { now: START, stamp: 0 };
  const client = {
    listDevices: async () => [{ sn: "S", devcode: 1, devaddr: 1, pn: "P", status: 0 }],
    lastData: async () => [{ title: "Timestamp", value: String(state.stamp), unit: "" }],
  };
  let monitor = new Monitor({ client, now: () => state.now, file });
  const restart = () => {
    monitor = new Monitor({ client, now: () => state.now, file });
  };
  /** At `minute`, the newest sample says it was taken `lag` before then. */
  const at = (minute, lag) => {
    state.now = START + minute * MIN;
    if (lag !== undefined) state.stamp = state.now - lag;
    return monitor.current();
  };
  return { at, restart };
}

const SIX = 6 * HOUR + 2 * MIN;

test("a whole-hour clock shift is believed after two samples watched arriving", async () => {
  const { at } = platform();
  assert.equal(gapOf(await at(0, SIX)).kind, "old", "already there: proves nothing");
  assert.equal(gapOf(await at(5, SIX)).kind, "old", "one arrival is not enough");
  const view = await at(10, SIX);
  assert.equal(gapOf(view), null);
  assert.equal(view.sampleAge, 2);
  assert.equal(view.readings.sampledAt, "2026-12-16 16:08:00");
});

test("a corrected sample still grows old when nothing new arrives", async () => {
  const { at } = platform();
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  for (const minute of [15, 19, 25]) await at(minute);
  assert.deepEqual(gapOf(await at(30)), { kind: "old", minutes: 22 });
});

test("a believed shift survives a long gap in watching", async () => {
  const { at } = platform();
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  const view = await at(400, SIX);
  assert.equal(gapOf(view), null, "a platform outage must not turn live readings into six-hour-old ones");
  assert.equal(view.sampleAge, 2);
});

test("a sample that really is old stays old after a gap, with the shift kept", async () => {
  const { at } = platform();
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  assert.deepEqual(gapOf(await at(400, SIX + 3 * HOUR)), { kind: "old", minutes: 3 * 60 + 2 });
});

test("a flapping platform reply does not drop the shift", async () => {
  const { at } = platform();
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  const state = await at(15, SIX);
  assert.equal(gapOf(state), null);
  await at(16, SIX + 40 * MIN); // an older sample comes back for a moment
  assert.equal(gapOf(await at(17, SIX)), null);
});

test("the shift is learned again after a gap when none was believed", async () => {
  const { at } = platform();
  await at(0, SIX);
  assert.equal(gapOf(await at(400, SIX)).kind, "old");
  assert.equal(gapOf(await at(405, SIX)).kind, "old");
  assert.equal(gapOf(await at(410, SIX)), null);
});

test("a lag that is not a whole number of hours is never corrected", async () => {
  const { at } = platform();
  for (const minute of [0, 5, 10]) await at(minute, SIX + 30 * MIN);
  assert.equal(gapOf(await at(15, SIX + 30 * MIN)).kind, "old");
});

test("once the clock is set right, the sample's own time is used at once", async () => {
  const { at } = platform();
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  const view = await at(15, 3 * MIN);
  assert.equal(view.sampleAge, 3);
  assert.equal(gapOf(view), null);
});

const stateFile = () => join(mkdtempSync(join(tmpdir(), "shift-")), "sample.json");

test("a believed shift survives a restart", async () => {
  const { at, restart } = platform({ file: stateFile() });
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  restart();
  assert.equal(gapOf(await at(11)), null, "the same sample");
  restart();
  assert.equal(gapOf(await at(15, SIX)), null, "a new one");
});

test("after a long stop the saved shift still applies to new samples", async () => {
  const { at, restart } = platform({ file: stateFile() });
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  restart();
  assert.equal(gapOf(await at(400, SIX)), null);
});

test("a late sample is told as minutes old, not hours", async () => {
  const { at } = platform();
  await at(0, SIX);
  await at(5, SIX);
  await at(10, SIX);
  for (const minute of [15, 19]) await at(minute);
  assert.deepEqual(gapOf(await at(25, 6 * HOUR + 12 * MIN)), { kind: "old", minutes: 12 });
  assert.equal(gapOf(await at(30, SIX)), null);
});
