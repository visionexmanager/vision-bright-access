// Speaks one fixed sentence, to check the Echo can hear us before relying on it.
import { configFromEnv } from "./server.js";
import { voiceMonkey } from "./voicemonkey.js";

const { alertToken: token, alertDevice: device } = configFromEnv();
if (!token || !device) {
  console.error("alerts are not configured: set VOICEMONKEY_TOKEN and VOICEMONKEY_DEVICE, then deploy");
  process.exitCode = 1;
} else {
  try {
    await voiceMonkey({ token, device })("هيدي تجربة تنبيه من نظام الطاقة.");
    console.log("test alert accepted: the speaker should have said it");
  } catch (error) {
    console.error(`test alert failed: ${error?.message ?? "error"}`);
    process.exitCode = 1;
  }
}
