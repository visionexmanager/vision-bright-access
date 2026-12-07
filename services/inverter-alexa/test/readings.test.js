import assert from "node:assert/strict";
import { test } from "node:test";
import { combine, describeTitles, interpret } from "../src/readings.js";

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

// The titles the owner's unit really reports (values invented).
const UNIT = [
  row("AC Input Voltage", "0", "V"),
  row("PV Input Voltage", "250", "V"),
  row("PV Input Power", "1500", "W"),
  row("Battery Voltage", "52", "V"),
  row("Battery Capacity", "70", "%"),
  row("Battery Charging Current", "15", "A"),
  row("Output Voltage", "230", "V"),
  row("Output Apparent Power", "800", "VA"),
  row("Output Active Power", "690", "W"),
  row("Nominal Output Voltage", "220", "V"),
  row("Output Source Priority", "SBU"),
];

test("panel volts, panel amps, house volts and priority are read", () => {
  const r = interpret(UNIT);
  assert.equal(r.pvWatts, 1500);
  assert.equal(r.pvVolts, 250);
  assert.equal(r.pvAmps, 6);
  assert.equal(r.outputVolts, 230);
  assert.equal(r.loadWatts, 690);
  assert.equal(r.outputPriority, "SBU");
});

test("panel power is never counted twice", () => {
  assert.equal(interpret([row("PV Input Power", "900", "W"), row("PV Charging Power", "700", "W")]).pvWatts, 900);
  assert.equal(
    interpret([row("PV1 Input Power", "900", "W"), row("PV2 Input Power", "600", "W"), row("Total PV Power", "1.5", "kW")]).pvWatts,
    1500,
  );
});

test("two panel inputs add their power and their own currents", () => {
  const r = interpret([
    row("PV1 Input Voltage", "200", "V"),
    row("PV2 Input Voltage", "100", "V"),
    row("PV1 Input Power", "1000", "W"),
    row("PV2 Input Power", "300", "W"),
  ]);
  assert.equal(r.pvWatts, 1300);
  assert.equal(r.pvAmps, 8);
  assert.equal(r.pvVolts, undefined);
});

test("two inverters add power and current, and share the battery", () => {
  const one = interpret(UNIT);
  const both = combine([one, one]);
  assert.equal(both.pvWatts, 3000);
  assert.equal(both.pvAmps, 12);
  assert.equal(both.loadWatts, 1380);
  assert.equal(both.chargeAmps, 30);
  assert.equal(both.batteryPercent, 70);
  assert.equal(both.outputVolts, 230);
  assert.equal(both.pvVolts, undefined);
});
