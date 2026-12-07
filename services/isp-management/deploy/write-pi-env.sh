#!/bin/bash
# Reads PI_* lines on stdin and puts them in the ISP environment file, replacing
# the same keys and keeping every other line. Run as root on the server by the
# isp-pi-env workflow. Prints one fixed line, never a value.
set -euo pipefail
umask 077
dir="${ISP_ENV_DIR:-/etc/visionex-isp}"
file="$dir/isp.env"

new="$(cat)"
keys='^(PI_BASE_URL|PI_USERNAME|PI_PASSWORD)='
[ "$(printf '%s\n' "$new" | grep -Ec "$keys")" = 3 ] && [ "$(printf '%s\n' "$new" | grep -c .)" = 3 ] \
  || { echo "env file: REFUSED (expected exactly the three PI lines)" >&2; exit 1; }
[ ! -L "$file" ] || { echo "env file: REFUSED (it is a symlink)" >&2; exit 1; }

mkdir -p "$dir"
chmod 700 "$dir"
tmp="$(mktemp "$dir/.isp.env.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
if [ -f "$file" ]; then grep -Ev "$keys" "$file" > "$tmp" || true; fi
printf '%s\n' "$new" >> "$tmp"
chmod 600 "$tmp"
mv "$tmp" "$file"
echo "env file: WRITTEN"
