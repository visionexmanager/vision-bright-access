#!/usr/bin/env bash
# Read-only security inventory of the VPS. Run as root by
# .github/workflows/server-security-audit.yml, which encrypts everything this
# prints before it leaves the runner: the repository and its logs are public.
#
# It installs nothing, writes nothing and restarts nothing. Credential values
# are masked on the server (redact below), so they are not in the report even
# in encrypted form.
set -uo pipefail
export LC_ALL=C

redact() {
  sed -E \
    -e "/(token|secret|passw|api[_-]?key|authorization)/I{ /^(passwordauthentication|permitemptypasswords|kbdinteractiveauthentication)/! s/([\"'\`])([^\"'\`]{6,})([\"'\`])/\1<redacted>\3/g }" \
    -e 's/((TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY)[A-Za-z0-9_]*[[:space:]]*[=:][[:space:]]*)[^[:space:]]+/\1<redacted>/Ig' \
    -e 's/[A-Za-z0-9+_=-]{32,}/<redacted>/g'
}

section() { printf '\n=== %s\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

{
section "os"
. /etc/os-release 2>/dev/null; echo "distro: ${PRETTY_NAME:-unknown}"
echo "kernel running: $(uname -r)"
echo "kernel newest installed: $(ls /boot/vmlinuz-* 2>/dev/null | sed 's|.*/vmlinuz-||' | sort -V | tail -1)"
echo "reboot required: $([ -f /var/run/reboot-required ] && echo yes || echo no)"
echo "uptime: $(uptime -p 2>/dev/null)"

section "updates"
UPGRADABLE=$(apt list --upgradable 2>/dev/null | grep -v '^Listing')
echo "upgradable: $(printf '%s' "$UPGRADABLE" | grep -c . )"
echo "from -security: $(printf '%s' "$UPGRADABLE" | grep -c -- '-security')"
printf '%s\n' "$UPGRADABLE" | grep -- '-security' | cut -d/ -f1 | head -40 | xargs
echo "unattended-upgrades: $(dpkg -l unattended-upgrades 2>/dev/null | grep -q '^ii' && echo installed || echo absent) / $(systemctl is-enabled unattended-upgrades 2>/dev/null)"
grep -rhE '^[^/]*APT::Periodic' /etc/apt/apt.conf.d/ 2>/dev/null

section "sshd effective"
sshd -T 2>/dev/null | grep -E '^(port|permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|permitemptypasswords|maxauthtries|logingracetime|x11forwarding|allowusers|allowgroups|allowtcpforwarding|usepam) '
echo "-- drop-ins"
for f in /etc/ssh/sshd_config.d/*.conf; do [ -f "$f" ] && { echo "# $(basename "$f")"; grep -vE '^\s*(#|$)' "$f"; }; done
echo "include in sshd_config: $(grep -cE '^\s*Include\s+/etc/ssh/sshd_config.d' /etc/ssh/sshd_config)"

section "accounts"
awk -F: '$7 !~ /(nologin|false|sync|halt|shutdown)$/ {print $1" uid="$3}' /etc/passwd
echo "uid 0: $(awk -F: '$3==0{print $1}' /etc/passwd | xargs)"
echo "with a usable password: $(awk -F: '$2 ~ /^\$/ {print $1}' /etc/shadow | xargs)"
echo "with an empty password: $(awk -F: '$2 == "" {print $1}' /etc/shadow | xargs)"
echo "sudo group: $(getent group sudo | cut -d: -f4)"
grep -rhE 'NOPASSWD' /etc/sudoers /etc/sudoers.d/ 2>/dev/null | grep -v '^#'
while IFS=: read -r user _ _ _ _ home _; do
  f="$home/.ssh/authorized_keys"
  [ -f "$f" ] || continue
  echo "authorized_keys $user: $(grep -cE '^(ssh|ecdsa|sk-|from=|command=|restrict)' "$f")"
  grep -E '^(ssh|ecdsa|sk-)' "$f" | awk '{print "   "$1" "$3" "$4}'
done < /etc/passwd

section "logins, last 7 days"
LOG=$(journalctl -u ssh -u sshd --since '7 days ago' --no-pager 2>/dev/null)
echo "failed password: $(printf '%s' "$LOG" | grep -c 'Failed password')"
echo "invalid user: $(printf '%s' "$LOG" | grep -c 'Invalid user')"
echo "accepted publickey: $(printf '%s' "$LOG" | grep -c 'Accepted publickey')"
echo "accepted password: $(printf '%s' "$LOG" | grep -c 'Accepted password')"
printf '%s\n' "$LOG" | grep 'Accepted password' | sed -E 's/ port .*//' | tail -10
echo "-- accepted: user, source, count"
printf '%s\n' "$LOG" | grep -oE 'Accepted [a-z]+ for [^ ]+ from [^ ]+' | awk '{print $4" "$6" "$2}' | sort | uniq -c | sort -rn | head -25
echo "-- last"
last -n 12 -i 2>/dev/null

section "firewall"
have ufw && ufw status verbose || echo "ufw absent"
echo "-- iptables INPUT / DOCKER-USER"
iptables -S INPUT 2>/dev/null | head -20
iptables -S DOCKER-USER 2>/dev/null
echo "-- ip6tables INPUT"
ip6tables -S INPUT 2>/dev/null | head -8
echo "fail2ban: $(systemctl is-active fail2ban 2>/dev/null)"
have fail2ban-client && fail2ban-client status 2>/dev/null

section "listening sockets"
ss -tlnpH 2>/dev/null | awk '{print "tcp "$4" "$6}' | sed -E 's/users:\(\("([^"]+)".*/\1/' | sort -u
ss -ulnpH 2>/dev/null | awk '{print "udp "$4" "$6}' | sed -E 's/users:\(\("([^"]+)".*/\1/' | sort -u

section "containers"
if have docker; then
  for c in $(docker ps -q); do
    docker inspect "$c" --format '{{.Name}} image={{.Config.Image}} user={{if .Config.User}}{{.Config.User}}{{else}}root{{end}} privileged={{.HostConfig.Privileged}} net={{.HostConfig.NetworkMode}} readonly={{.HostConfig.ReadonlyRootfs}} capdrop={{.HostConfig.CapDrop}} secopt={{.HostConfig.SecurityOpt}} mounts=[{{range .Mounts}}{{.Source}}:{{.Destination}}:rw={{.RW}} {{end}}]'
    docker port "$c" 2>/dev/null | sed 's/^/    publish /'
  done
fi

section "nginx"
nginx -t 2>&1 | tail -1
nginx -T 2>/dev/null | grep -E '^\s*(# configuration file|server_name|listen|location|proxy_pass|allow|deny|auth_basic|autoindex|ssl_protocols|server_tokens|limit_req|client_max_body_size)'
for cert in /etc/letsencrypt/live/*/cert.pem; do [ -f "$cert" ] && echo "cert $(basename "$(dirname "$cert")"): $(openssl x509 -noout -enddate -in "$cert")"; done

section "services"
systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null | awk '{print $1}' | xargs
echo "failed: $(systemctl --failed --no-legend --plain 2>/dev/null | awk '{print $1}' | xargs)"

section "scheduled jobs"
for u in $(cut -d: -f1 /etc/passwd); do
  jobs=$(crontab -l -u "$u" 2>/dev/null | grep -vE '^\s*(#|$)')
  [ -n "$jobs" ] && { echo "crontab $u:"; printf '%s\n' "$jobs" | sed 's/^/  /'; }
done
echo "cron.d: $(ls /etc/cron.d 2>/dev/null | xargs)"
systemctl list-timers --no-legend --plain 2>/dev/null | awk '{print $(NF-1)}' | xargs

section "signs of intrusion"
echo "ld.so.preload: $([ -s /etc/ld.so.preload ] && echo PRESENT || echo absent)"
echo "-- processes running from a temporary or deleted file"
for p in /proc/[0-9]*; do
  exe=$(readlink "$p/exe" 2>/dev/null) || continue
  case "$exe" in /tmp/*|/dev/shm/*|/var/tmp/*|*"(deleted)") echo "${p#/proc/} $(cat "$p/comm" 2>/dev/null) $exe";; esac
done | head -20
echo "-- executables in temporary directories"
find /tmp /var/tmp /dev/shm -xdev -type f -perm -111 2>/dev/null | head -20
echo "-- set-uid files outside the system directories"
find / -xdev -type f -perm -4000 ! -path '/usr/*' ! -path '/snap/*' ! -path '/var/lib/docker/*' ! -path '/var/lib/containerd/*' 2>/dev/null | head -20
echo "-- busiest processes"
ps -eo pid,user,pcpu,pmem,comm --sort=-pcpu 2>/dev/null | head -8

section "deploy hook"
PID=$(ss -tlnpH 'sport = :9000' 2>/dev/null | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)
if [ -n "${PID:-}" ]; then
  echo "user: $(ps -o user= -p "$PID")"
  echo "cwd: $(readlink "/proc/$PID/cwd")"
  echo "cmdline: $(tr '\0' ' ' < "/proc/$PID/cmdline")"
  echo "unit: $(grep -oE '[^/]+\.service' "/proc/$PID/cgroup" | head -1)"
  CWD=$(readlink "/proc/$PID/cwd")
  SCRIPT=$(tr '\0' '\n' < "/proc/$PID/cmdline" | grep -E '\.(sh|js|cjs|mjs|py|json)$' | head -1)
  case "${SCRIPT:-}" in /*|"") ;; *) SCRIPT="$CWD/$SCRIPT";; esac
  if [ -n "${SCRIPT:-}" ] && [ -f "$SCRIPT" ]; then
    echo "-- $SCRIPT ($(stat -c '%a %U' "$SCRIPT"))"; head -80 "$SCRIPT"
  fi
  UNIT=$(grep -oE '[^/]+\.service' "/proc/$PID/cgroup" | head -1)
  [ -n "$UNIT" ] && { echo "-- unit file"; systemctl cat "$UNIT" 2>/dev/null; }
  for s in "$CWD/deploy.sh" "$(dirname "${SCRIPT:-/nonexistent}")/deploy.sh"; do
    [ -f "$s" ] && { echo "-- $s"; head -60 "$s"; break; }
  done
else
  echo "nothing listens on 9000"
fi

section "secret files"
find /etc /opt /srv /var/www /root /home -xdev -maxdepth 5 -type f \( -name '.env' -o -name '*.env' -o -name '*.pem' -path '*private*' \) ! -path '*/node_modules/*' -printf '%m %u %p\n' 2>/dev/null | head -40
find /root /home -maxdepth 3 -type f -name 'id_*' ! -name '*.pub' -printf '%m %u %p\n' 2>/dev/null
} 2>&1 | redact
