#!/bin/sh
# Watchdog for the night manager. Restarts the supervisor if it crashes or is killed
# (the pull-the-plug test), until shift.json records that the shift ended.
#   caffeinate -dimsu scripts/night-crew.sh RUN_NAME [supervisor flags...]
set -u
cd "$(dirname "$0")/.." || exit 1
NAME=${1:?Usage: scripts/night-crew.sh RUN_NAME [flags]}
case "$NAME" in *[!A-Za-z0-9_-]*) echo "Invalid run name" >&2; exit 1;; esac
STATE="runs/$NAME/shift.json"
mkdir -p "runs/$NAME"
while :; do
  began=$(date +%s)
  node src/night-crew.mjs "$@"
  code=$?
  if [ -f "$STATE" ] && grep -qE '"ended":[0-9]' "$STATE"; then exit 0; fi
  # A start that fails at once (bad flags, changed settings) will not fix itself.
  if [ "$code" -eq 1 ] && [ $(($(date +%s) - began)) -lt 10 ]; then fails=$((${fails:-0} + 1)); else fails=0; fi
  if [ "$fails" -ge 3 ]; then echo "Giving up after 3 failed starts" >&2; exit 1; fi
  echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) watchdog restart {\"exit\":$code}" >> "runs/$NAME/watchdog.log"
  sleep 5
done
