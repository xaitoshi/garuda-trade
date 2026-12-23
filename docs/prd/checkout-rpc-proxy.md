# PRD: checkout RPC proxy (`POST /api/rpc`)

Status: building. Branch `cursor/farcaster-mini-app-f7b0`. Owner: Anthony. Nothing deploys without his go.

## Problem
- Browser checkout talks to the public `api.mainnet-beta.solana.com` (the `VITE_EARLY_RPC` default). It is rate limited and hangs.
- First real purchase: the browser `confirmTransaction` never returned, so `POST /api/purchases/:id/confirm` was never called and the page sat on "confirming". Commit 29e838a made that non-fatal (5s race). The pre-sign USDC balance check (`getTokenAccountBalance`) still has no timeout and uses the same public RPC.
- The server already has a paid RPC (`CHECKOUT_RPC_URL`, Helius). Its key must never reach the browser bundle.

## Design
- New route `POST /rpc` on garuda-api (nginx exposes it as `/api/rpc`, same as every other route). It forwards JSON-RPC 2.0 to the server's `CHECKOUT_RPC_URL`.
- Enabled only when mainnet checkout is ON **and** `CHECKOUT_RPC_URL` is a custom (non-public) RPC. Otherwise the route does not exist (404) and the web falls back to the public RPC. Kill switch: `CHECKOUT_RPC_PROXY=0` in `.env` (then restart the API).
- Upstream: one `fetch` with an 8s timeout. Response capped at 1 MiB. The upstream URL and key are never put in a response, an error or a log line. Upstream failures return a generic JSON-RPC error (`-32003`, HTTP 502/504).
- Web: the mainnet `Connection` (used by `pay.ts`) and Privy's `solana:mainnet` RPC point at `${origin}${API_URL}/rpc`. A `fetch` wrapper tries the proxy first (6s) and, if the proxy errors, times out, or is missing, re-sends the same request to the public RPC. After a proxy failure the web skips the proxy for 60s so a dead proxy does not cost 6s per call.
- No websockets. The proxy is HTTP only, so the browser confirm is a `getSignatureStatuses` poll (not `confirmTransaction`, which opens a websocket subscription). It is still non-fatal and capped at 5s; the server confirm poll stays the source of truth.
- Pre-sign balance check gets a 6s timeout. A timeout is treated like the existing mainnet "busy RPC" case: not fatal, the wallet and the server still check.
- Privy's `rpcSubscriptions` for mainnet stays on the public websocket URL (lazy, only opens if Privy subscribes).

## Allowlist (exact JSON-RPC methods)
`getLatestBlockhash`, `getBlockHeight`, `isBlockhashValid`, `getBalance`, `getTokenAccountBalance`, `getAccountInfo`, `getMultipleAccounts`, `getSignatureStatuses`, `getFeeForMessage`, `getMinimumBalanceForRentExemption`, `sendTransaction`, `simulateTransaction`.
Everything else: 403 with `-32601`. Param guards: `params` is an array of at most 3 items; `getSignatureStatuses` at most 20 signatures; `getMultipleAccounts` at most 10 keys; `sendTransaction` / `simulateTransaction` take a base64 string of at most 1700 chars (a transaction is at most 1232 bytes).

## Limits
- Batch (JSON array) at most 4 requests; empty batch rejected.
- Request body at most 8 KiB.
- Per IP, in process (same limiter as the rest of the API): 120 requests/min on `/rpc`, and 10 `sendTransaction` per min. On top of the global 300/min per IP. 429 with `Retry-After`.
- No cookies, no auth (checkout can start before sign-in). CORS follows the API's existing rules.

## Rollout
1. Merge the branch; build web (`VITE_MINIAPP_TRADING=1 VITE_FARCASTER_WALLET=1`, no `VITE_EARLY_RPC`) and the API tarball.
2. API first (adds the route; nothing uses it yet), `pm2 restart garuda-api --update-env`, check `POST /api/rpc` with `getLatestBlockhash`.
3. Then swap the web root. Old web keeps working against the new API.

## Rollback
- Web: restore the previous web root (the browser then uses the public RPC as before).
- API: set `CHECKOUT_RPC_PROXY=0` and restart, or swap back the previous `/opt/garuda`.

## Tests
- `packages/api/test/rpc-proxy.test.ts`: allowlist, param guards, batch cap, body cap, rate limits, upstream timeout, upstream error/redaction (key never in output), 404 when not configured.
- `packages/web/test/pay.test.ts` and `rpc-fetch.test.ts`: proxy-first fetch with fallback and cooldown, balance check timeout is non-fatal, signature polling, a hanging browser RPC still reaches the server confirm.
