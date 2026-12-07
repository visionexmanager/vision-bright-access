// Entry point: wires the pieces together and starts listening.
import { createServer } from "node:http";
import { startAlerts } from "./alerts.js";
import { DessClient } from "./dess.js";
import { Monitor } from "./monitor.js";
import { createSkill } from "./skill.js";
import { configFromEnv, createHandler } from "./server.js";
import { voiceMonkey } from "./voicemonkey.js";

const config = configFromEnv();
const monitor = new Monitor({
  client: new DessClient({ username: config.username, password: config.password, profile: config.profile }),
  serial: config.serial,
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

// Spoken alerts are off until both values are configured.
const alertsOn = Boolean(config.alertToken && config.alertDevice);
console.log(JSON.stringify({ event: alertsOn ? "alerts_on" : "alerts_off" }));
if (alertsOn) {
  startAlerts({
    monitor,
    announce: voiceMonkey({ token: config.alertToken, device: config.alertDevice }),
    log: (event) => console.log(JSON.stringify(event)),
  });
}
