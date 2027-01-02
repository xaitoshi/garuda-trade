# Updates without downtime

`bash scripts/ops/deploy-vps.sh` updates the site and the API. Visitors see no errors; for a second or two an answer is slower.
`WEB_ONLY=1` updates only the site.

## Why it needs more than two copies behind nginx

The API keeps trading accounts in memory and runs the risk worker. Two copies working at once would overwrite each other's
accounts and could send an order twice. So exactly one copy works, and a Postgres advisory lock says which
(`packages/db/src/leader.ts`).

## What happens

1. The new version goes to `/opt/garuda/releases/<commit>` and starts on the free port (4501 or 4502) in standby: it listens, loads the
   market list and books, and does nothing else.
2. If it is not ready in 150 s, or has no live Phoenix prices, it is removed. The old version never noticed.
3. The old version starts no new background jobs and finishes the one under way.
4. nginx sends new requests to the new version, which keeps them waiting (`Gate` in `packages/worker/src/handover.ts`).
5. The old version finishes its answers and orders, saves, closes the database, and lets the lock go last.
6. The new version takes the lock, reads the accounts and answers, the waiting requests first.

If step 6 fails, the script goes back to the old version. After a crash the API listens again at once and keeps requests waiting
while it starts.

## Rules

- A migration may only add. Renaming or dropping a column goes in a later deploy, when no running version uses it.
- Do not use `pm2 restart` to update, and do not start a second server on the production database without `GARUDA_HANDOVER=1`.
- After a change in `/opt/garuda/.env`: `bash /opt/garuda/current/scripts/ops/server/switch-api.sh /opt/garuda/current`.
- Go back to an earlier version: the same command with `/opt/garuda/releases/<commit>`.
- State of a running copy: `curl 127.0.0.1:4501/_gate` (or 4502).
