# PRD: Mainnet USDC payouts with mandatory manual approval

Status: building. Live `garuda.markets` runs `GARUDA_CHAIN=off`. Devnet chain mode stays refused for any value other than `devnet`.

## Goal

Enable automated Solana **mainnet-beta** USDC payouts on the live API without turning on `GARUDA_CHAIN=devnet` and without auto-approving any payout. Every mainnet request waits for an admin. After approval, the existing `SolanaTreasuryPayout` executor sends USDC. Reject reverses the profit sweep. Retry re-queues a failed send.

Payouts stay **off** unless `GARUDA_PAYOUT_MAINNET=true` (exact) or the existing `GARUDA_CHAIN=devnet` path is on.

## Safety invariants

1. `GARUDA_CHAIN` is unchanged: unset/`off` keeps checkout/knights off; `devnet` keeps the current payout path; `mainnet` still refuses to start.
2. Mainnet payouts cannot run at the same time as `GARUDA_CHAIN=devnet`.
3. When mainnet payouts are requested, boot **refuses to start** unless:
   - `GARUDA_ADMIN_TOKEN` is set and at least 24 characters (otherwise payouts would sit in `pending_approval` with no admin API).
   - The payout RPC genesis hash is Solana mainnet-beta (`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`). Devnet and testnet hashes refuse.
   - A dedicated payout treasury keypair file is readable.
   - A payout RPC URL is set.
4. Effective `autoMaxUsd` is **0** on mainnet, regardless of `GARUDA_PAYOUT_AUTO_MAX` (default `$500` stays for devnet). Every mainnet request lands in `pending_approval`. Reconcile never auto-approves.
5. `SolanaTreasuryPayout` still refuses a mainnet RPC URL unless the mainnet payout path sets `allowMainnet`. Devnet construction is unchanged.
6. Development and tests use mocks/fakes. No real mainnet transaction is sent from this work.
7. Existing `payouts` / `payout_ledger` schema is enough. No migration.

## Env (live VPS)

| Key | Value |
| --- | --- |
| `GARUDA_CHAIN` | `off` (or unset). Do not set `devnet`. |
| `GARUDA_PAYOUT_MAINNET` | `true` (exact). Anything else keeps mainnet payouts off. |
| `GARUDA_PAYOUT_RPC_URL` | Mainnet RPC. Falls back to `CHECKOUT_RPC_URL`. Required when the flag is on. |
| `GARUDA_PAYOUT_USDC_MINT` | Optional. Defaults to Circle mainnet USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`. |
| `GARUDA_PAYOUT_KEYPAIR_PATH` | Dedicated payout treasury keypair (Solana CLI JSON, mode 0600). Not the knight mint key. |
| `GARUDA_ADMIN_TOKEN` | Required. At least 24 characters. |
| `GARUDA_PAYOUT_SPLIT` | Unchanged (default 0.8). |
| `GARUDA_PAYOUT_AUTO_MAX` | Ignored on mainnet; forced to 0. |

Leave `GARUDA_PAYOUT_EXECUTOR` unset or `treasury-key`. `squads` is still refused.

## Cluster and explorer

- `/verify` `reserve.cluster` is `"mainnet-beta"` when mainnet payouts are active, `"devnet"` otherwise.
- `/rules` `payouts.cluster` is `"mainnet-beta"` or `"devnet"` so `/payouts` can build explorer links.
- Mainnet explorer URLs have **no** `?cluster=` query (Solana Explorer defaults to mainnet). Devnet links keep `?cluster=devnet`.
- `/payouts` copy: when `autoApproveUpToUsd` is `0`, do not say a request is "above the auto-approve limit". Say Garuda reviews every payout before it is sent.

## `/verify` reserve

When mainnet payouts are active, `/verify` reads the live USDC balance of the **payout treasury** (mint + payout RPC), unless `GARUDA_RESERVE_ADDRESS` / `GARUDA_RESERVE_MINT` / `GARUDA_RESERVE_RPC_URL` override those fields. A failed RPC read stays `unavailable`, never a fake zero. Unset reserve with payouts off stays the empty panel.

## Admin flow

1. Trader `POST /challenges/:id/payouts` → profit swept, status `pending_approval`. Nothing is sent.
2. Admin `POST /admin/payouts/:id/approve` with `Authorization: Bearer $GARUDA_ADMIN_TOKEN` → `approved` → executor `submit` → `paid` (or `failed` after retries).
3. Admin `POST /admin/payouts/:id/reject` `{ "reason": "..." }` → `rejected`, profit returned to the account.
4. Admin `POST /admin/payouts/:id/retry` on `failed` (or backoff `approved`) → send again. Idempotent per payout id via the on-chain reference key.

## Out of scope

- Squads multisig executor.
- Changing payout math, split, minimum, or the profit sweep.
- Turning on `GARUDA_CHAIN=mainnet`.
- Unrelated UI, FAQ, or checkout.

## Tasks

1. Parse mainnet payout env; keep the flag off by default.
2. Boot guards: admin token, mainnet genesis, dedicated keypair, refuse mix with devnet chain.
3. Force `autoMaxUsd = 0`; construct `SolanaTreasuryPayout` with `allowMainnet`; run payout reconcile while `GARUDA_CHAIN` is off.
4. Cluster-aware `/verify`, CSV, `/rules`, and `/payouts` explorer links; reserve reads the mainnet treasury.
5. `/payouts` copy for mandatory review.
6. Unit + HTTP tests with fakes. Run `packages/api`, `packages/worker`, `packages/chain`, `packages/web` tests and `packages/web` build. Check `/payouts` at 1440×900 and 390×844.
