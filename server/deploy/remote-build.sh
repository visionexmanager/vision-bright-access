#!/usr/bin/env bash
# Rebuild the website on the VPS, over SSH. Piped to the server by deploy.yml
# and spa-deploy-doctor.yml with SITE set to the checkout's directory.
#
# This replaced a webhook on port 9000 that was open to the internet over plain
# HTTP, so its token crossed the network unencrypted.
#
# The build log stays on the server (the repository's job logs are public).
# deploy.sh gets /dev/null as stdin: this script arrives on stdin, and a child
# that read it would swallow the lines below.
set -uo pipefail
cd "${SITE:?SITE is not set}" || exit 1
[ -x ./deploy.sh ] || { echo "deploy.sh is missing or not executable"; exit 1; }
LOG=/var/log/visionex-deploy.log
umask 077
# One build at a time: two writing dist together would serve a mix of both.
flock -w 600 /run/visionex-deploy.lock ./deploy.sh >"$LOG" 2>&1 </dev/null
code=$?
echo "deploy.sh exit code: $code"
[ "$code" = 0 ] || echo "The log is on the server: $LOG"
exit "$code"
