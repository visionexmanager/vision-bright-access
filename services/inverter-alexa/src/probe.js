// Prints which reading TITLES the inverter reports and which of them were
// recognised. Titles and units only: never values, never serial numbers, so the
// output is safe to read in a public CI log.
import { DessClient, survey } from "./dess.js";
import { Monitor } from "./monitor.js";
import { describeTitles } from "./readings.js";
import { configFromEnv } from "./server.js";

const config = configFromEnv();
const client = new DessClient({ username: config.username, password: config.password, profile: config.profile });
const monitor = new Monitor({
  client,
  serial: config.serial,
});

try {
  const { readings, rows, answered, sampleAge } = await monitor.current();
  // How far behind the platform is: a delay, not a reading.
  console.log(`platform sample age in minutes: ${sampleAge ?? "unknown"}`);
  // The format of the sample time, every digit hidden.
  console.log(`sample time format: ${String(readings.sampledAt ?? "none").replace(/\d/g, "9")}`);
  console.log(`read with: ${client.readAction ?? "unknown"}`);
  // Device types and status codes only, never serial numbers.
  for (const line of client.summary ?? []) console.log(`device ${line}`);
  console.log(`inverters added together: ${answered}`);
  console.log(`titles reported (${rows.length}):`);
  for (const line of describeTitles(rows)) console.log(`  - ${line}`);
  console.log(`recognised: ${Object.keys(readings).join(", ") || "(none)"}`);
} catch (error) {
  console.error(`probe failed: ${error?.name ?? "Error"}: ${error?.message ?? ""}`);
  // Structure only: field names and the two small device numbers, never serials.
  if (client.shape) console.error(`list shape: ${JSON.stringify(client.shape)}`);
  const device = monitor.devices?.[0];
  if (device) console.error(`device: devcode=${JSON.stringify(device.devcode)} devaddr=${JSON.stringify(device.devaddr)} pn_len=${String(device.pn).length} sn_len=${String(device.sn).length}`);
  for (const line of client.attempts ?? []) console.error(`tried ${line}`);
  try {
    for (const line of await survey(client)) console.error(`survey ${line}`);
  } catch (inner) {
    console.error(`survey failed: ${inner?.message ?? ""}`);
  }
  process.exitCode = 1;
}
