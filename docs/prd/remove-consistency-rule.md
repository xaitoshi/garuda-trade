# PRD: Remove the consistency rule

Version 1.0 · 2026-12-29 · Status: spec, then build on `cursor/remove-consistency-rule-40ee` off `main` (rules v1.8.0).

Not a deploy. No live-money flag, no `.env` edit, no schema change, no mainnet transaction.

## 1. Problem

The best-day consistency rule (best UTC day at most 50% of profitable days) still gates evaluation passes and funded payouts on Demo, Squire, Knight, Paladin and Ascended. Pixel Knight already has no best-day rule (`bestDayMaxShareForTier`, rules v1.7.0). The owner wants that gate removed on every tier. The minimum 3 UTC trading days stays.

## 2. Goal measure

This loosens two rates:

- **Pass rate.** An evaluation can pass with 10% closed profit, a flat book, and 3 trading days even when one day holds most of the profit.
- **Payout rate.** A funded payout request is no longer refused with `best_day_rule`.

Manual graduation approval remains the control on who receives a funded account.

## 3. Live baseline (2026-12-29, around 1:40 PM KST)

10 active accounts outside Demo and Pixel Knight (9 Squire, 1 Knight). The best is at +2.82% closed. 0 funded accounts. No account passes immediately on deploy.

## 4. Locked product

| | |
|---|---|
| Best-day / consistency | Off on every tier, for evaluation passes and funded payouts |
| Trading days | At least 3 UTC days, unchanged |
| Other rules | Unchanged: 10% closed profit target, flat to pass, 3% daily loss soft lock, 6% static max drawdown, 80% split, $20 minimum payout, graduation approval |
| Source of truth | `packages/rules/src/published.ts`. `COMMON_RULES.bestDayMaxShare` is 1 (gate off). `bestDayMaxShareForTier` returns 1 for every tier. `RULES_VERSION` 1.9.0 |
| Persisted accounts | Limits are not stored. Postgres and the trading sandbox reload `limitsForTier` on restore, so an old row cannot keep the 50% gate |
| API shape | Keep `bestDayMaxShare`, `bestDayMaxShareByTier`, `pathToFunded.bestDay`, and payout quote fields. Values become 1 / disabled. `best_day_rule` stays a possible reason string for old clients |
| Copy | Public and in-app copy no longer presents the rule as active |

## 5. Tasks

1. Publish the rule change and bump `RULES_VERSION` to 1.9.0 with a changelog entry.
2. Engine, pass path, payout quote, and backtests read the published share. Existing accounts pick it up on load.
3. Update public and in-app copy: landing FAQ, challenges, challenge info, `/verify` changelog, terminal, payouts helper, Farcaster/mini app, backtests, admin graduation table, `docs/trading-rules.md`, README, llms.txt.
4. Tests: a non-Pixel-Knight tier passes with concentrated profit, 10% closed, flat, and 3 days; 2 trading days still cannot pass; a funded payout is not blocked by `best_day_rule`; a Postgres restart still uses the published share.

## 6. Acceptance checks

- Squire (and any other non-Pixel-Knight tier) passes with 10% closed profit, flat, 3 trading days, and one day holding most of the profit.
- The same account still cannot pass with only 2 trading days.
- A funded payout request on a concentrated profit cycle is not refused with `best_day_rule`.
- `GET /rules` and `/verify` publish version 1.9.0 and `bestDayMaxShare` 1 on every tier.
- Reloading a stored account applies `bestDayMaxShare` 1 from `limitsForTier`.
- Landing, challenges, rules, terms, terminal Path to Funded, mini app, and admin copy do not present the 50% rule as active.
- Full test suite, typecheck, and web build pass.
- Changed web views render at 1440×900 and 390×844 with `document.scrollWidth <= innerWidth`.

## 7. Not in this change

No new DB tables, no per-tick writes, no payout-page rewrite (`packages/api/src/payouts.ts`, `packages/chain/src/payouts.ts`, `packages/web/src/pages/Payouts.tsx` stay untouched), no live-money flag, no deploy, no merge to main.
