import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The server is reachable only through GitHub Actions, so a hardening step that
// locks that access out cannot be undone from here. And the deploy must never
// again depend on a port that anyone on the internet can call.

const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const script = read("server/security/harden.sh");
const wf = read(".github/workflows/server-hardening.yml");
const body = (name: string) => script.slice(script.indexOf(`${name}() {`), script.indexOf("\n}\n", script.indexOf(`${name}() {`)));

describe("server hardening cannot lock the workflow out", () => {
  it("arms the revert before changing SSH, and validates before reloading", () => {
    const ssh = body("ssh_apply");
    expect(ssh.indexOf("arm ssh")).toBeGreaterThan(-1);
    expect(ssh.indexOf("arm ssh")).toBeLessThan(ssh.indexOf('cat > "$DROPIN"'));
    expect(ssh.indexOf("sshd -t")).toBeLessThan(ssh.indexOf("\n  reload_ssh"));
    expect(ssh).toContain("PermitRootLogin prohibit-password");
    expect(ssh).not.toContain("PermitRootLogin no");
    expect(ssh).not.toContain("PubkeyAuthentication no");
  });

  it("allows SSH and the Docker bridge before the firewall starts", () => {
    const fw = body("firewall_apply");
    const enable = fw.indexOf("ufw --force enable");
    expect(enable).toBeGreaterThan(-1);
    for (const rule of ["arm firewall", "ufw allow 22/tcp", "ufw allow in on docker0"]) {
      expect(fw.indexOf(rule), rule).toBeGreaterThan(-1);
      expect(fw.indexOf(rule), rule).toBeLessThan(enable);
    }
    // Rate-limiting SSH would refuse the workflows' own bursts of connections.
    expect(fw).not.toContain("ufw limit");
  });

  it("confirms only over a new connection, and is manual on main", () => {
    expect(wf).toContain("ControlMaster no");
    expect(wf.indexOf("ssh-apply")).toBeLessThan(wf.indexOf("confirm-ssh"));
    expect(wf.indexOf("firewall-apply")).toBeLessThan(wf.indexOf("confirm-firewall"));
    expect(wf).not.toMatch(/^\s*(schedule|push|pull_request|workflow_run):/m);
    expect(wf).toContain("if: github.ref == 'refs/heads/main'");
    expect(wf).toContain("permissions:\n  contents: read");
  });
});

describe("deploying needs no public port", () => {
  it("no workflow calls the old hook or sends a token over plain HTTP", () => {
    for (const file of readdirSync(".github/workflows")) {
      const text = read(`.github/workflows/${file}`);
      expect(text, file).not.toContain("x-deploy-token");
      expect(text, file).not.toMatch(/http:\/\/[^\s"']*:9000/);
    }
  });

  it("builds over SSH without printing the build log", () => {
    const deploy = read(".github/workflows/deploy.yml");
    const build = read("server/deploy/remote-build.sh");
    expect(deploy).toContain('ssh target "SITE=\'$SITE\' bash -ls" < server/deploy/remote-build.sh');
    expect(build).toContain('./deploy.sh >"$LOG" 2>&1 </dev/null');
    expect(build).toContain('exit "$code"');
  });

  // nginx reads dist/ as another user. A private umask here took the site down
  // with a 403 on 2026-12-08.
  it("leaves the built site readable by the web server", () => {
    const code = read("server/deploy/remote-build.sh").split("\n").filter((line) => !line.startsWith("#")).join("\n");
    expect(code).toContain("umask 022");
    expect(code).not.toMatch(/umask 0?[0-7]?[27]7\b/);
    expect(code.indexOf("umask 022")).toBeLessThan(code.indexOf("./deploy.sh >"));
    expect(code.lastIndexOf("\nreadable\n")).toBeGreaterThan(code.indexOf("./deploy.sh >"));
  });
});
