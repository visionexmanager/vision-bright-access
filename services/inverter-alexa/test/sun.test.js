import assert from "node:assert/strict";
import { test } from "node:test";
import { sunTimes, sunWindow } from "../src/sun.js";

// South Lebanon. Local time is UTC+2 in winter and UTC+3 in summer.
const [LAT, LON] = [33.4, 35.35];
const minutes = (ms) => Math.round(ms / 60_000);
const at = (iso) => Date.parse(iso);

function near(actual, expected, label) {
  assert.ok(Math.abs(minutes(actual - at(expected))) <= 6, `${label}: ${new Date(actual).toISOString()} vs ${expected}`);
}

test("sunrise and sunset come out within a few minutes of the almanac", () => {
  const winter = sunTimes(LAT, LON, at("2026-12-09T09:00:00Z"));
  near(winter.rise, "2026-12-09T04:30:00Z", "winter sunrise (06:30)");
  near(winter.set, "2026-12-09T14:31:00Z", "winter sunset (16:31)");
  const summer = sunTimes(LAT, LON, at("2026-06-21T09:00:00Z"));
  near(summer.rise, "2026-06-21T02:29:00Z", "summer sunrise (05:29)");
  near(summer.set, "2026-06-21T16:51:00Z", "summer sunset (19:51)");
});

test("late in the evening still belongs to the day that has just ended", () => {
  const noon = sunTimes(LAT, LON, at("2026-12-09T09:00:00Z"));
  const night = sunTimes(LAT, LON, at("2026-12-09T21:30:00Z"));
  assert.ok(Math.abs(night.set - noon.set) < 5 * 60_000);
  const early = sunTimes(LAT, LON, at("2026-12-10T00:30:00Z"));
  assert.ok(Math.abs(early.rise - sunTimes(LAT, LON, at("2026-12-10T09:00:00Z")).rise) < 5 * 60_000);
});

test("the window runs from an hour after sunrise to just before the Alexa turns it off", () => {
  const window = sunWindow(LAT, LON)(at("2026-12-09T09:00:00Z"));
  assert.match(window.fromText, /^07:(2|3)\d$/);
  assert.match(window.toText, /^15:(1|2)\d$/);
  assert.ok(window.to > window.from);
  assert.equal(sunWindow(80, 0)(at("2026-06-21T09:00:00Z")), null, "midnight sun has no window");
});
