# PRD note: website copy without "devnet" (docs/prd/copy-no-devnet.md)

Asked by Anthony on 2026-12-16 ("Can u make sure the website copy does not have devnet anymore"). Branch cursor/copy-no-devnet, off 7989c35 (live).

## Goal
No user-visible "devnet", "Devnet", "testnet", "test USDC", "test SOL" or "no real money" copy on garuda.markets.

## Scope
- Copy only. Cluster selection, explorer `?cluster=` params, RPC config, env flags and payout behaviour do not change.
- Neutral production copy. No new promises (no payout timing, KYC or amount claims).
- "Simulated account" wording stays: it describes the evaluation accounts and is accurate.
- The "Payouts are not enabled on this server." line stays as it is (it does not say devnet).
- Admin pages (/admin) are internal and keep their devnet wording.

## Changes
- /payouts banner, "USDC (devnet)" label, treasury note.
- /challenges devnet note and pay note (only rendered when the server runs devnet checkout; live health.chain is "off", so hidden today).
- Checkout receipt "Network" label and the checkout USDC error messages that include the cluster name.

## Rollout
Web only. No API change, so DEPLOYED_COMMIT stays 7989c35 and DEPLOYED.md records the web commit.
