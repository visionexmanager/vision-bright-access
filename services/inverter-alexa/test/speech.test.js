import assert from "node:assert/strict";
import { test } from "node:test";
import { answer, languageOf, messages } from "../src/speech.js";

const R = { batteryPercent: 86.4, batteryVolts: 52.3, batteryState: "charging", loadWatts: 1320, loadPercent: 31, pvWatts: 2000, gridOn: true, gridVolts: 229 };

test("English answers", () => {
  assert.equal(answer("battery", R, "en-US"), "The battery is at 86 percent, 52.3 volts, and it is charging.");
  assert.match(answer("load", R, "en-US"), /1.3 kilowatts, about 6 amps at 220 volts.*31 percent/);
  assert.match(answer("solar", R, "en-GB"), /2 kilowatts/);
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

const PANELS = { pvWatts: 1800, pvVolts: 240, pvAmps: 7.5, loadWatts: 690, outputVolts: 230, batteryPercent: 60, batteryVolts: 52, chargeAmps: 20, batteryState: "charging" };

test("solar is given in kilowatts, and each kind of amps says which side it is", () => {
  assert.equal(
    answer("solar", PANELS, "ar-SA"),
    "الألواح عم تنتج 1.8 كيلو واط، يعني بتعادل حوالي 7.8 أمبير على كهربا البيت 230 فولت. والبيت عم يصرف 3 أمبير. أما على خط الألواح نفسه: 7.5 أمبير تيار مستمر على 240 فولت.",
  );
  assert.match(answer("solar", { pvWatts: 400 }, "ar-SA"), /400 واط/);
  assert.match(answer("battery", PANELS, "ar-SA"), /20 أمبير على خط البطارية/);
});

test("production and consumption are compared on the house side", () => {
  assert.match(answer("compare", PANELS, "ar-SA"), /7.8 أمبير.*3 أمبير.*في زيادة 4.8 أمبير/);
  const short = { pvWatts: 460, loadWatts: 920, dischargeAmps: 9 };
  assert.match(answer("compare", short, "ar-SA"), /في نقص 2.1 أمبير، عم يجو من البطارية/);
  assert.match(answer("compare", { ...short, dischargeAmps: 0, gridOn: true }, "en-US"), /2.1 amps short, coming from the grid/);
  assert.match(answer("compare", { pvWatts: 500, loadWatts: 520 }, "ar-SA"), /قد بعضن/);
});

test("a low figure with a full battery is explained, and only then", () => {
  const full = { pvWatts: 380, loadWatts: 330, batteryPercent: 100, batteryVolts: 54, chargeAmps: 1 };
  assert.match(answer("solar", full, "ar-SA"), /البطارية شبه مليانة/);
  assert.match(answer("compare", full, "ar-SA"), /البطارية شبه مليانة/);
  assert.doesNotMatch(answer("solar", { ...full, batteryPercent: 60 }, "ar-SA"), /شبه مليانة/);
  assert.doesNotMatch(answer("solar", { ...full, dischargeAmps: 10 }, "ar-SA"), /شبه مليانة/);
  assert.doesNotMatch(answer("solar", { ...full, pvWatts: 2500 }, "ar-SA"), /شبه مليانة/);
});

test("today's production and the working mode", () => {
  assert.match(answer("today", { energyTodayKwh: 7.43 }, "ar-SA"), /7.4 كيلو واط ساعة/);
  assert.match(answer("today", {}, "ar-SA"), /ما لقيت إنتاج اليوم/);
  assert.equal(answer("mode", { mode: "Battery Mode", outputPriority: "SBU" }, "ar-SA"), "الإنفيرتر بوضع البطارية. أولوية التغذية: SBU.");
  assert.match(answer("mode", { mode: "Off-Grid Mode" }, "ar-SA"), /بلا كهربا الدولة/);
  assert.match(answer("mode", { mode: "Line Mode" }, "en-US"), /in Line mode/);
});

test("the age of a reading is said naturally, and a silent inverter is a warning", () => {
  const { stale } = messages("ar-SA");
  assert.match(stale(2), /دقيقتين/);
  assert.match(stale(5), /5 دقايق/);
  assert.match(stale(15), /15 دقيقة/);
  assert.match(stale(180), /ما بعت شي من حوالي 3 ساعة/);
});
