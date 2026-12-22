#!/bin/sh
# Watchdog for the TNM.ai Night Shift. Restarts the supervisor if it crashes or is killed
# (the pull-the-plug test), until shift.json records that the shift ended.
#   caffeinate -dimsu scripts/night-shift.sh RUN_NAME [supervisor flags...]
set -u
cd "$(dirname "$0")/.." || exit 1
NAME=${1:?Usage: scripts/night-shift.sh RUN_NAME [flags]}
case "$NAME" in *[!A-Za-z0-9_-]*) echo "Invalid run name" >&2; exit 1;; esac
STATE="runs/$NAME/shift.json"
mkdir -p "runs/$NAME"
while :; do
  node src/night-shift.mjs "$@"
  code=$?
  if [ -f "$STATE" ] && grep -q '"ended"' "$STATE"; then exit 0; fi
  echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) watchdog restart {\"exit\":$code}" >> "runs/$NAME/watchdog.log"
  sleep 5
done
