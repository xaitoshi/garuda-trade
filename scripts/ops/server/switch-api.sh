#!/usr/bin/env bash
# Update the API without downtime (docs/zero-downtime-deploy.md). Runs on the server: switch-api.sh <release folder>
#   1. the new version starts beside the old one and gets ready; if it does not, it is removed and nothing changed
#   2. nginx sends new requests to it; it keeps them waiting
#   3. the old version finishes its answers and orders, saves, and lets the database lock go
#   4. the new version takes the lock and answers, the waiting requests first
set -euo pipefail
REL="$(readlink -f "$1")"
UP=/etc/nginx/conf.d/garuda-api-upstream.conf
RUN="$REL/scripts/ops/server/run-api.sh"
exec 9>/opt/garuda/.switch.lock
flock -n 9 || { echo "another update is running" >&2; exit 1; }

old="$(sed -nE 's/^ *server 127\.0\.0\.1:([0-9]+) max_fails=0;.*/\1/p' "$UP")"
[ -n "$old" ] || { echo "no active port in $UP" >&2; exit 1; }
new=4501; [ "$old" = 4501 ] && new=4502
gate() { curl -fsS -m 3 "127.0.0.1:$1/_gate" 2>/dev/null || true; }
point() { # active port, other port
  printf 'upstream garuda_api {\n  server 127.0.0.1:%s max_fails=0;\n  server 127.0.0.1:%s backup max_fails=0;\n}\n' "$1" "$2" > "$UP.tmp"
  mv "$UP.tmp" "$UP"; nginx -t -q && nginx -s reload
}
wait_for() { # port, text, seconds
  for _ in $(seq $(($3 * 5))); do case "$(gate "$1")" in *"$2"*) return 0;; esac; sleep 0.2; done; return 1
}

pm2 delete "garuda-api-$new" >/dev/null 2>&1 || true
pm2 start "$RUN" --name "garuda-api-$new" --interpreter bash --kill-timeout 80000 -- "$REL" "$new" >/dev/null
if ! wait_for "$new" '"built":true' 150 || [[ "$(gate "$new")" != *phoenix-live* ]]; then
  echo "the new version did not get ready; the old one keeps running" >&2
  pm2 logs "garuda-api-$new" --err --nostream --lines 15 2>/dev/null | sed -E 's/(api-key=)[^ "&]+/\1***/g' >&2 || true
  pm2 delete "garuda-api-$new" >/dev/null; exit 1
fi
echo "api: new version ready on $new"

pm2 sendSignal SIGUSR2 "garuda-api-$old" >/dev/null 2>&1 || true   # no new background jobs on the old one
wait_for "$old" '"jobs":0' 20 || true
point "$new" "$old"
sleep 1                                                             # nginx lets its old workers go
t0=$(date +%s%3N)
pm2 stop "garuda-api-$old" >/dev/null 2>&1 &
if ! wait_for "$new" '"state":"active"' 100; then
  echo "the new version did not take over; going back to the old one" >&2
  wait || true
  pm2 delete "garuda-api-$new" >/dev/null 2>&1 || true
  pm2 restart "garuda-api-$old" >/dev/null; point "$old" "$new"; exit 1
fi
echo "api: switched in $(( $(date +%s%3N) - t0 )) ms"
wait || true
pm2 delete "garuda-api-$old" >/dev/null 2>&1 || true
pm2 save >/dev/null
ln -sfn "$REL" /opt/garuda/current
# the last three versions stay, to go back with: switch-api.sh /opt/garuda/releases/<commit>
ls -1dt /opt/garuda/releases/*/ | tail -n +4 | while read -r d; do [ "$(readlink -f "$d")" = "$REL" ] || rm -rf "$d"; done
