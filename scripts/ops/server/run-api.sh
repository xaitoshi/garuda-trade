#!/usr/bin/env bash
# One Garuda API process (pm2 runs this): run-api.sh <release folder> <port>. Secrets stay in /opt/garuda/.env.
set -euo pipefail
cd "$1"
set -a; . /opt/garuda/.env; set +a
export PORT="$2" HOST=127.0.0.1 GARUDA_HANDOVER=1
exec node --import tsx packages/worker/src/server.ts
