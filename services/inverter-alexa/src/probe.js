// Prints which reading TITLES the inverter reports and which of them were
// recognised. Titles and units only: never values, never serial numbers, so the
// output is safe to read in a public CI log.
import { DessClient } from "./dess.js";
import { Monitor } from "./monitor.js";
import { describeTitles } from "./readings.js";
import { configFromEnv } from "./server.js";

const config = configFromEnv();
const monitor = new Monitor({
  client: new DessClient({ username: config.username, password: config.password, profile: config.profile }),
  serial: config.serial,
});

try {
  const { readings, rows } = await monitor.current();
  console.log(`titles reported (${rows.length}):`);
  for (const line of describeTitles(rows)) console.log(`  - ${line}`);
  console.log(`recognised: ${Object.keys(readings).join(", ") || "(none)"}`);
} catch (error) {
  console.error(`probe failed: ${error?.name ?? "Error"}: ${error?.message ?? ""}`);
  process.exitCode = 1;
}
