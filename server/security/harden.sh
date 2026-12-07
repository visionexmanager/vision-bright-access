#!/usr/bin/env bash
# Hardening steps for the VPS, run as root by
# .github/workflows/server-hardening.yml, which proves from outside that the
# server is still reachable between them. Usage: harden.sh <step>
#
# ssh-apply and firewall-apply each arm a timer FIRST that undoes the change in
# five minutes. Only `confirm`, sent over a new connection, disarms it, so a
# change that cuts the workflow off removes itself.
#
# Prints states, never values: the job log is public.
set -uo pipefail
export LC_ALL=C

DROPIN=/etc/ssh/sshd_config.d/00-visionex-hardening.conf
HOOK=/root/visionex-webhook.cjs

fail() { echo "FAILED: $1"; exit 1; }

arm() { # name, command that undoes the change
  systemctl stop "vx-revert-$1.timer" >/dev/null 2>&1
  systemctl reset-failed "vx-revert-$1.service" >/dev/null 2>&1
  systemd-run --quiet --on-active=300 --unit="vx-revert-$1" /bin/sh -c "$2" || fail "could not arm the $1 revert timer"
}

reload_ssh() { systemctl reload ssh >/dev/null 2>&1 || systemctl try-restart ssh >/dev/null 2>&1; }

state() {
  echo "ssh password login : $(sshd -T 2>/dev/null | awk '$1=="passwordauthentication"{print $2}')"
  echo "ssh root login     : $(sshd -T 2>/dev/null | awk '$1=="permitrootlogin"{print $2}')"
  echo "firewall           : $(ufw status 2>/dev/null | awk 'NR==1{print $2}')"
  echo "fail2ban           : $(systemctl is-active fail2ban 2>/dev/null)"
  echo "listener on 9000   : $(ss -tlnH 'sport = :9000' 2>/dev/null | grep -c . )"
  echo "reboot required    : $([ -f /var/run/reboot-required ] && echo yes || echo no)"
}

# What the media container can reach: the other services on the Docker bridge
# address (which pass through the host's firewall) and the internet.
reach() {
  docker exec visionex-media node -e '
    const net = require("net");
    const targets = [8090, 8091, 8097, 8098, 8099].map((p) => ["172.17.0.1", p, "host-" + p]);
    targets.push(["github.com", 443, "internet"]);
    const check = ([host, port, label]) => new Promise((done) => {
      const s = net.connect({ host, port });
      const end = (ok) => { s.destroy(); done(label + "=" + (ok ? "ok" : "no")); };
      s.setTimeout(5000, () => end(false));
      s.on("connect", () => end(true));
      s.on("error", () => end(false));
    });
    Promise.all(targets.map(check)).then((r) => console.log(r.join("\n")));
  ' 2>/dev/null || fail "could not test from inside the media container"
}

ssh_apply() {
  [ -s /root/.ssh/authorized_keys ] || fail "root has no authorized key; passwords stay on"
  grep -qE '^\s*Include\s+/etc/ssh/sshd_config.d/' /etc/ssh/sshd_config || fail "sshd_config does not include the drop-in directory"
  arm ssh "rm -f $DROPIN; systemctl reload ssh || systemctl try-restart ssh"
  # sshd keeps the FIRST value it reads, so 00- wins over cloud-init's 50-.
  cat > "$DROPIN" <<'CONF'
# Managed by .github/workflows/server-hardening.yml
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PermitEmptyPasswords no
X11Forwarding no
MaxAuthTries 4
LoginGraceTime 30
CONF
  chmod 644 "$DROPIN"
  if ! sshd -t >/dev/null 2>&1; then rm -f "$DROPIN"; fail "sshd rejects the new configuration"; fi
  if [ "$(sshd -T 2>/dev/null | awk '$1=="passwordauthentication"{print $2}')" != no ]; then
    rm -f "$DROPIN"; fail "another file overrides the setting"
  fi
  reload_ssh
  echo "ssh: password login off (reverts in 5 minutes unless confirmed)"
}

firewall_apply() {
  command -v ufw >/dev/null 2>&1 || fail "ufw is not installed"
  [ "$(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | xargs)" = 22 ] || fail "sshd is not on port 22 only; not touching the firewall"
  arm firewall "ufw --force disable"
  ufw allow 22/tcp >/dev/null || fail "could not allow SSH"
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  # Containers reach each other's published ports through the host.
  ufw allow in on docker0 >/dev/null || fail "could not allow the Docker bridge"
  ufw delete allow 9000 >/dev/null 2>&1
  ufw delete allow 9000/tcp >/dev/null 2>&1
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw --force enable >/dev/null || fail "ufw did not start"
  echo "firewall: on, 22/80/443 only (reverts in 5 minutes unless confirmed)"
}

confirm() {
  systemctl stop "vx-revert-$1.timer" || fail "no $1 revert timer to disarm: the change may already be undone"
  echo "$1: confirmed"
}

hook_retire() {
  command -v pm2 >/dev/null 2>&1 || fail "pm2 not found"
  name=$(pm2 jlist 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const list = JSON.parse(s.slice(s.indexOf("[{") < 0 ? s.lastIndexOf("[") : s.indexOf("[{")));
      const hit = list.find((p) => p.pm2_env.pm_exec_path === process.argv[1]);
      if (hit) console.log(hit.name);
    });' "$HOOK")
  if [ -n "$name" ]; then
    pm2 delete "$name" >/dev/null 2>&1 || fail "pm2 could not stop the hook"
    pm2 save --force >/dev/null 2>&1 || fail "pm2 could not save its list"
  fi
  # The file holds the old token; keep it for `revert`, readable by root only.
  [ -f "$HOOK" ] && chmod 600 "$HOOK"
  [ "$(ss -tlnH 'sport = :9000' | grep -c .)" = 0 ] || fail "something still listens on 9000"
  echo "deploy hook on 9000: stopped"
}

revert() {
  rm -f "$DROPIN"; reload_ssh
  ufw --force disable >/dev/null 2>&1
  echo "reverted: ssh settings and firewall are as they were (the port 9000 hook stays off)"
}

case "${1:-}" in
  state) state ;;
  reach) reach ;;
  ssh-apply) ssh_apply ;;
  firewall-apply) firewall_apply ;;
  confirm-ssh) confirm ssh ;;
  confirm-firewall) confirm firewall ;;
  hook-retire) hook_retire ;;
  revert) revert ;;
  *) fail "unknown step" ;;
esac
