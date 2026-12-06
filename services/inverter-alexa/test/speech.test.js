import assert from "node:assert/strict";
import { test } from "node:test";
import { answer, languageOf } from "../src/speech.js";

const R = { batteryPercent: 86.4, batteryVolts: 52.3, batteryState: "charging", loadWatts: 1320, loadPercent: 31, pvWatts: 2000, gridOn: true, gridVolts: 229 };

test("English answers", () => {
  assert.equal(answer("battery", R, "en-US"), "The battery is at 86 percent, 52.3 volts, and it is charging.");
  assert.match(answer("load", R, "en-US"), /1320 watts.*31 percent/);
  assert.match(answer("solar", R, "en-GB"), /2000 watts/);
  assert.match(answer("grid", { gridOn: false }, "en-US"), /grid power is off/);
});

test("Arabic answers for ar locales", () => {
  assert.equal(languageOf("ar-SA"), "ar");
  assert.match(answer("battery", R, "ar-SA"), /البطارية على 86 بالمية/);
  assert.match(answer("grid", { gridOn: false }, "ar-SA"), /قاطعة/);
  assert.match(answer("solar", { pvWatts: 0 }, "ar-SA"), /ما عم تنتج/);
});

test("a missing reading is said plainly, in the right language", () => {
  assert.match(answer("battery", {}, "en-US"), /could not find the battery level/);
  assert.match(answer("battery", {}, "ar-SA"), /ما لقيت نسبة البطارية/);
});

test("status joins what is known and skips what is not", () => {
  const text = answer("status", { batteryPercent: 50, gridOn: false }, "en-US");
  assert.match(text, /battery is at 50 percent/);
  assert.match(text, /grid power is off/);
  assert.doesNotMatch(text, /panels/);
});

test("unknown topics fall back, unknown locales default to English", () => {
  assert.match(answer("nonsense", R, "fr-FR"), /did not understand/);
});
