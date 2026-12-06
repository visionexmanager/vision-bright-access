import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const awk = new URL("../nginx/site-block.awk", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const block = new URL("../nginx/inverter-alexa.location.conf", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const hasAwk = spawnSync("awk", ["--version"]).error === undefined || spawnSync("awk", ["-W", "version"]).error === undefined;

// The shape the live site file has: a TLS block, and a second block that only redirects.
const SITE = `server {
    listen 443 ssl;
    server_name visionex.app;
    # a comment with a brace { that must not count
    location / { try_files $uri /index.html; }
}
server {
    listen 80;
    return 301 https://$host$request_uri;
}
`;

function run(site) {
  const dir = mkdtempSync(join(tmpdir(), "vx-awk-"));
  const siteFile = join(dir, "site.conf");
  writeFileSync(siteFile, site);
  const r = spawnSync("awk", ["-f", awk, block, siteFile], { encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, status: r.status };
}

const open = (text) => (text.match(/\{/g) ?? []).length;
const close = (text) => (text.match(/\}/g) ?? []).length;

test("the block lands inside the 443 server block, not the redirect one", { skip: !hasAwk }, () => {
  const { out, status } = run(SITE);
  assert.equal(status, 0);
  assert.ok(out.indexOf("/internal/inverter-alexa/alexa") < out.indexOf("listen 80;"), "before the port-80 block");
  assert.ok(out.indexOf("/internal/inverter-alexa/alexa") > out.indexOf("location / {"), "after the existing routes");
  const stripped = out.replace(/#.*$/gm, "");
  assert.equal(open(stripped), close(stripped), "braces still balance");
});

test("running it twice gives the same file, and edits replace rather than stack", { skip: !hasAwk }, () => {
  const once = run(SITE).out;
  const twice = run(once).out;
  assert.equal(twice, once);
  assert.equal(once.match(/>>> visionex-inverter-alexa/g).length, 1);
});

test("a site with no 443 block is refused, not guessed at", { skip: !hasAwk }, () => {
  const { status, err } = run("server {\n    listen 80;\n}\n");
  assert.notEqual(status, 0);
  assert.match(err, /NO_443_BLOCK/);
});

test("an unclosed marker is refused", { skip: !hasAwk }, () => {
  const { status, err } = run(`${SITE}# >>> visionex-inverter-alexa (managed by deploy-inverter-alexa.yml) >>>\n`);
  assert.notEqual(status, 0);
  assert.match(err, /UNCLOSED_MARKER/);
});
