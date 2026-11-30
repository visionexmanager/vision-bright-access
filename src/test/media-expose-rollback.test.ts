/**
 * The `expose` step is the one place this repository edits the live web server.
 * On 2026-11-30 it failed, rolled back, and left nginx with a config it could not
 * load: the rollback removed the rate-limit file while the restored site still
 * used its zone. These run the rollback itself, taken from the workflow, against
 * throwaway files.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKFLOW = readFileSync(".github/workflows/deploy-media-processor.yml", "utf8").replace(/\r\n/g, "\n");

/** `bash` on the runner; Git's own on Windows, where `bash` may be the WSL stub. */
const BASH = ["C:/Program Files/Git/bin/bash.exe", "bash"].find((candidate) => {
  try {
    return execFileSync(candidate, ["-c", "echo ok"], { encoding: "utf8" }).trim() === "ok";
  } catch {
    return false;
  }
});

function restoreFunction(): string {
  const found = /^( +)restore\(\) \{\n[\s\S]*?\n\1\}$/m.exec(WORKFLOW);
  if (!found) throw new Error("restore() is no longer in the workflow");
  return found[0];
}

const OLD_SITE = "location /internal/media/ { limit_req zone=media_zone burst=10; }\n";
const BARE_SITE = "location / { try_files $uri /index.html; }\n";

function rollBack(files: { backup: string; limit?: string; limitBackup?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "vx-expose-"));
  const at = (name: string) => join(dir, name).replace(/\\/g, "/");
  try {
    writeFileSync(at("site"), "the new site\n");
    writeFileSync(at("backup"), files.backup);
    if (files.limit !== undefined) writeFileSync(at("limit"), files.limit);
    if (files.limitBackup !== undefined) writeFileSync(at("limit.bak"), files.limitBackup);
    execFileSync(BASH!, ["-c", [
      "set -uo pipefail",
      'sudo() { "$@"; }',
      "nginx() { return 0; }",
      "systemctl() { return 0; }",
      `SITE='${at("site")}' BACKUP='${at("backup")}' LIMIT='${at("limit")}' LIMIT_BACKUP='${at("limit.bak")}'`,
      restoreFunction(),
      "restore",
    ].join("\n")]);
    return {
      site: readFileSync(at("site"), "utf8"),
      limit: existsSync(at("limit")) ? readFileSync(at("limit"), "utf8") : null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("rolling back the media route", () => {
  it("has a bash to run it with", () => {
    expect(BASH).toBeDefined();
  });

  it("puts back the rate-limit file that was there before", () => {
    const after = rollBack({ backup: OLD_SITE, limit: "new zone\n", limitBackup: "old zone\n" });
    expect(after).toEqual({ site: OLD_SITE, limit: "old zone\n" });
  });

  it("keeps the file when the restored site uses its zone and there was no copy", () => {
    const after = rollBack({ backup: OLD_SITE, limit: "new zone\n" });
    expect(after).toEqual({ site: OLD_SITE, limit: "new zone\n" });
  });

  it("removes the file after a failed first install", () => {
    const after = rollBack({ backup: BARE_SITE, limit: "new zone\n" });
    expect(after).toEqual({ site: BARE_SITE, limit: null });
  });

  it("never removes the file without looking, in either rollback", () => {
    const removals = WORKFLOW.split("\n").filter((line) => /sudo rm -f .*(LIMIT|visionex-media-limit)/.test(line));
    expect(removals).toHaveLength(2);
    expect(WORKFLOW.match(/elif ! sudo grep -q 'zone=media_zone' "\$BACKUP"; then\n +sudo rm -f "\$LIMIT"/g)).toHaveLength(2);
  });

  it("asks for the site by name over TLS before deciding it is down", () => {
    expect(WORKFLOW).toContain("LOCAL=$($PROBE -o /dev/null -w '%{http_code}' https://visionex.app/)");
    expect(WORKFLOW).not.toMatch(/LOCAL=\$\(curl[^\n]*http:\/\/127\.0\.0\.1\//);
  });
});
