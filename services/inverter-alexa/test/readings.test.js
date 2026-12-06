import assert from "node:assert/strict";
import { test } from "node:test";
import { describeTitles, interpret } from "../src/readings.js";

const row = (title, value, unit = "") => ({ title, value, unit });

const SAMPLE = [
  row("Grid voltage", "229.4", "V"),
  row("AC output apparent power", "1500", "VA"),
  row("AC output active power", "1320", "W"),
  row("Output load percent", "31", "%"),
  row("Battery voltage", "52.3", "V"),
  row("Battery capacity", "86", "%"),
  row("Battery charging current", "12", "A"),
  row("Battery discharge current", "0", "A"),
  row("PV1 input power", "1.2", "kW"),
  row("PV2 input power", "800", "W"),
  row("Inverter heat sink temperature", "41", "°C"),
  row("Working mode", "Line Mode"),
];

test("typical Voltronic-style titles are recognised", () => {
  const r = interpret(SAMPLE);
  assert.equal(r.gridVolts, 229.4);
  assert.equal(r.gridOn, true);
  assert.equal(r.loadWatts, 1320, "active power, not apparent");
  assert.equal(r.loadPercent, 31);
  assert.equal(r.batteryVolts, 52.3);
  assert.equal(r.batteryPercent, 86);
  assert.equal(r.batteryState, "charging");
  assert.equal(r.pvWatts, 2000, "panel inputs are summed and kW converted");
  assert.equal(r.temperature, 41);
  assert.equal(r.mode, "Line Mode");
});

test("a grid at zero volts means the grid is off", () => {
  assert.equal(interpret([row("Grid voltage", "0.0", "V")]).gridOn, false);
});

test("non-numeric values are ignored, missing fields stay absent", () => {
  const r = interpret([row("Battery capacity", "--", "%")]);
  assert.equal(r.batteryPercent, undefined);
  assert.deepEqual(interpret([]), {});
});

test("describeTitles never contains values", () => {
  const lines = describeTitles([row("Battery voltage", "52.3", "V"), row("Working mode", "Line Mode")]);
  assert.deepEqual(lines, ["Battery voltage [V]", "Working mode"]);
});
