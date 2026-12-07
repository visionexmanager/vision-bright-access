import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The server audit reads a production machine from a PUBLIC repository's
// Actions. It is safe only while the report is encrypted before it leaves the
// runner, credential values are masked on the server, and nothing is changed.

const wf = readFileSync(".github/workflows/server-security-audit.yml", "utf8").replace(/\r/g, "");
const script = readFileSync("server/security/audit.sh", "utf8").replace(/\r/g, "");

describe("server security audit", () => {
  it("is manual and read-only on the repository", () => {
    expect(wf).toContain("workflow_dispatch:");
    expect(wf).not.toMatch(/^\s*(schedule|push|pull_request|workflow_run):/m);
    expect(wf).toContain("permissions:\n  contents: read");
  });

  it("never prints the report, and uploads only the encrypted form", () => {
    const mentions = wf.split("\n").filter((line) => /report\.txt|key\.txt/.test(line) && !line.trim().startsWith("#"));
    expect(mentions.length).toBeGreaterThan(0);
    for (const line of mentions) expect(line).not.toMatch(/\b(cat|tee|head|tail|grep)\b|GITHUB_STEP_SUMMARY/);
    expect(wf).toContain("path: ${{ runner.temp }}/out");
    expect(wf).toContain("-out out/report.enc");
    expect(wf).toContain("rm -f report.txt key.txt");
  });

  it("changes nothing on the server", () => {
    const code = script.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
    const writes = /\b(apt(-get)? (install|upgrade|update|remove)|systemctl (start|stop|restart|reload|enable|disable|mask)|ufw (allow|deny|enable|disable|delete|reset)|iptables -[AIDFPX]|sed -i|useradd|userdel|usermod)\b/;
    // Commands whose names are also parts of paths: only at a command position.
    const commands = /(^|[;&|({]|\bthen|\bdo)\s*(rm|mv|cp|chmod|chown|tee|passwd|kill|pkill) /m;
    expect(code).not.toMatch(writes);
    expect(code).not.toMatch(commands);
    // The guard must be able to fail.
    expect("x; rm -f /etc/hosts").toMatch(commands);
    expect("systemctl restart ssh").toMatch(writes);
  });

  it("masks credential values and keeps the settings it is there to read", () => {
    const redact = script.slice(script.indexOf("redact() {"), script.indexOf("section() {"));
    const fake = "abc123" + "def456ghi";
    const input = [
      `const DEPLOY_TOKEN = '${fake}';`,
      `if (req.headers['x-deploy-token'] !== "${fake}") return;`,
      `Environment=API_KEY=${fake}`,
      `x ${"A1b2".repeat(10)} y`,
      "passwordauthentication yes",
      "permitrootlogin without-password",
    ].join("\n");
    const out = execFileSync("bash", ["-c", `${redact}\nredact`], { input, encoding: "utf8" });
    expect(out).not.toContain(fake);
    expect(out).not.toContain("A1b2A1b2");
    expect(out).toContain("passwordauthentication yes");
    expect(out).toContain("permitrootlogin without-password");
  });
});
