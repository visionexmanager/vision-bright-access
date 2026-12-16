// Entry point: wires the pieces together and starts listening.
import { createServer } from "node:http";
import { join } from "node:path";
import { startAlerts } from "./alerts.js";
import { BatteryEstimator } from "./battery.js";
import { caller } from "./call.js";
import { GRID_KEYBOARD, KEYBOARD, startBot } from "./bot.js";
import { DessClient } from "./dess.js";
import { GridChat } from "./grid-chat.js";
import { History } from "./history.js";
import { Heaters, urlCommand } from "./heaters.js";
import { LoadSwitch, parseHours } from "./load-switch.js";
import { Monitor } from "./monitor.js";
import { houseDevices, Orders } from "./orders.js";
import { Plugs } from "./plugs.js";
import { createSkill } from "./skill.js";
import { configFromEnv, createHandler } from "./server.js";
import { telegram } from "./telegram.js";
import { tuyaSwitch } from "./tuya.js";
import { sunWindow } from "./sun.js";
import { parseLocation, Weather } from "./weather.js";

const config = configFromEnv();
const battery = new BatteryEstimator({
  file: join(config.stateDir, "battery.json"),
  batteryWh: config.batteryWh,
  log: (event) => console.log(JSON.stringify(event)),
});
const monitor = new Monitor({
  client: new DessClient({ username: config.username, password: config.password, profile: config.profile }),
  serial: config.serial,
  battery,
  file: join(config.stateDir, "sample.json"),
  log: (event) => console.log(JSON.stringify(event)),
});
if (!config.skillId) {
  console.error(JSON.stringify({ event: "no_skill_id", note: "every Alexa request is refused until ALEXA_SKILL_ID is set" }));
}

const handler = createHandler({ skill: createSkill({ monitor }), skillId: config.skillId });
const send500 = (res) => {
  if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
  res.end('{"error":"server_error"}');
};

createServer((req, res) => {
  handler(req, res).catch(() => send500(res));
}).listen(config.port, config.host, () => {
  console.log(JSON.stringify({ event: "listening", host: config.host, port: config.port }));
});

// Warm the cache so the first spoken question is fast; a failure here is not fatal.
monitor.warm().then(
  () => console.log(JSON.stringify({ event: "warm_ok" })),
  (error) => console.error(JSON.stringify({ event: "warm_failed", type: error?.name ?? "Error", message: String(error?.message ?? "").slice(0, 80) })),
);

// Alerts are off until both values are configured.
const alertsOn = Boolean(config.telegramToken && config.telegramChatId);
console.log(JSON.stringify({ event: alertsOn ? "alerts_on" : "alerts_off" }));
console.log(JSON.stringify({ event: battery.calibrated ? "battery_estimate_on" : battery.enabled ? "battery_estimate_waiting" : "battery_estimate_off" }));
if (alertsOn) {
  const chat = { token: config.telegramToken, chatId: config.telegramChatId };
  const log = (event) => console.log(JSON.stringify(event));
  const history = new History({ file: join(config.stateDir, "history.json"), log });
  const mute = { until: 0 }; // set from the chat, read by the alerts
  const settings = { batteryWh: config.batteryWh, heaterWatts: config.heaterWatts };
  const gridChat = new GridChat({ file: join(config.stateDir, "grid-chat.json"), log });
  const announceGrid = async (text, options) => {
    if (gridChat.id) await telegram({ token: chat.token, chatId: gridChat.id, keyboard: GRID_KEYBOARD })(text, options);
  };
  const place = parseLocation(config.location);
  const weather = place ? new Weather({ ...place, panelWatts: config.panelWatts }) : undefined;
  log({ event: weather ? "weather_on" : "weather_off" });
  const cloud = tuyaSwitch({ ...config.tuya, log });
  // Hours typed by the owner win; otherwise the sun decides, like the Alexa schedule.
  const hours = config.switchHours || !place ? parseHours(config.switchHours) : sunWindow(place.latitude, place.longitude);
  const loadSwitch = new LoadSwitch({
    command: cloud?.send,
    offUrl: config.switchOffUrl,
    onUrl: config.switchOnUrl,
    hours,
    file: join(config.stateDir, "switch.json"),
    log,
  });
  log({ event: loadSwitch.configured ? "switch_ready" : "switch_not_set" });
  // A read, so the keys are proved at deploy time and nothing is switched.
  cloud?.check().then((ok) => ok && log({ event: "switch_cloud_ok" }));
  const heaters = new Heaters({
    heaters: config.heaters.map((h) => ({
      id: h.id,
      name: h.id === 1 ? "السخان الأخضر" : "السخان الموف",
      watts: h.watts,
      command: tuyaSwitch({ ...config.tuya, deviceId: h.tuyaDevice, log })?.send ?? urlCommand(h),
    })),
    hours,
    minBattery: config.heaterMinBattery,
    file: join(config.stateDir, "heaters.json"),
    log,
  });
  log({ event: heaters.configured ? "heaters_ready" : "heaters_not_set" });
  const plugs = new Plugs({
    plugs: config.plugs.map((p) => ({
      id: p.id,
      command: tuyaSwitch({ ...config.tuya, deviceId: p.tuyaDevice, log })?.send ?? urlCommand(p),
    })),
    hours,
    file: join(config.stateDir, "plugs.json"),
    log,
  });
  log({ event: plugs.configured ? "plugs_ready" : "plugs_not_set" });
  const orders = new Orders({
    devices: houseDevices({ plugs, heaters, loadSwitch }),
    file: join(config.stateDir, "orders.json"),
    log,
  });
  const ring = caller({ user: config.callUser, log }) ?? undefined;
  log({ event: ring ? "call_ready" : "call_not_set" });
  startAlerts({ ring, monitor, announce: telegram({ ...chat, keyboard: KEYBOARD }), announceGrid, weather, loadSwitch, heaters, plugs, orders, history, mute, log, file: join(config.stateDir, "alerts.json") });
  startBot({ ...chat, ring, monitor, battery, history, mute, settings, gridChat, weather, loadSwitch, heaters, plugs, orders, log });
}
