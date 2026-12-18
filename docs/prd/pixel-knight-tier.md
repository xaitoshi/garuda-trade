# PRD: Pixel Knight tier

Version 1.0 · 2026-12-18 · Status: spec, then build on `cursor/pixel-knight-tier-1ef9` off `da71fec` (`cursor/stale-book-deploy`).

Not a deploy. No live-money flag, no `.env` edit, no schema change. `tier` columns are free `text` (ledger, trading accounts, waitlist). There is no CHECK or enum, so no migration.

## 1. Problem

Garuda sells one paid tier on mainnet: Squire, $5,000, $39, capped at 100 (`squire-launch`). Knight ($10,000), Paladin and Ascended stay on the waitlist. There is no $10 entry account, and a pass on every paid tier today can scale up the funded ladder.

## 2. Locked product

| | |
|---|---|
| Id | `pixel_knight` |
| Name | Pixel Knight (never labelled as the $10,000 Knight) |
| Place | After Demo, before Squire: `/challenges`, landing ("Challenges from $10"), admin tier filter, tier lists |
| Account | $1,000 |
| Fee | $10. Revive 20% off: $8 |
| Rules | Same percentages as Squire (`COMMON_RULES`): 10% target ($100, closed balance, flat, no time limit), 3% daily loss ($30, start-of-day equity, 00:00 UTC), 6% static drawdown ($60, floor $940, never trails), 3 trading days, best day ≤ 50% of profitable days, same per-market leverage |
| Wallet | 10 accounts per wallet per tier, 10 per checkout (existing caps) |
| Pass | Funded $1,000, 80% split, $20 minimum payout. `isScalingTier` is false. It does not become Squire or any higher tier |
| Cap | Own sale `pixel-knight`, 100 accounts. Squire's `squire-launch` counter is untouched. `/challenges` shows both remainders |
| Mainnet | `pixel_knight` and `squire` check out. `knight`, `paladin`, `ascended` stay `waitlist_only` |
| Codes | `usd_off` and `pct_off` price off the $10 fee. `free_squire` stays Squire-only |
| Points | 25% of the tier price on pass and on funded (250 points) |

## 3. Design

### 3.1 Rules

`TIERS.pixel_knight` in `packages/rules/src/published.ts`. Order is Demo, Pixel Knight, Squire, Knight, Paladin, Ascended (`TIER_ORDER`).

`ScalingTier` excludes `demo` and `pixel_knight`. `isScalingTier("pixel_knight")` is false. `scalingTable()` stays Squire → Ascended. A funded Pixel Knight stores no level-up progress. A payout does not resize it.

Rules version 1.6.0.

### 3.2 Cap and checkout

`pixelKnightSaleConfig` builds a `SaleConfig` with sale id `pixel-knight`, tier `pixel_knight`, cap and display cap 100. It shares Squire's open time, override and test wallets so it is on sale alongside Squire. It does not call `useClaims` (free Squire codes do not take its slots).

`PurchaseService` holds, sells and releases on the sale for that order's tier. A Pixel Knight quote never writes a `squire-launch` row. Knight, Paladin and Ascended still throw `409 waitlist_only` on mainnet.

`GET /launch` adds `pixelKnight` next to `squire` (`tier`, `state`, `cap`, `left`, `sold`, `checkout`). The challenges page uses the same pill as Squire: "N of 100 left", and stops checkout at 0.

### 3.3 Art

Source: clean black-armour pixel knight, flat grey, no baked-in price. Grey is removed by a flood fill from the edges (crisp alpha, no blur). Assets sit on the same near-black as the other cards (`#0c0c0d`):

- `packages/web/public/art/cards/pixel.png` — 600×1000 portrait
- `packages/web/public/art/knights/pixel-{active,wounded,victory,dormant}.png` — 800×800. The four files match, as 1..4 do. Wounded, victory and dormant stay CSS filters
- `packages/web/public/art/nft/pixel.png` and `art/knights/knight-pixel.png` — the same square, for the NFT
- `packages/web/public/art/icons/icon-pixel.png` — 200×200

`artKey("pixel_knight")` is `"pixel"`. `levelOfTier` for Squire..Ascended stays 1..4. Demo still falls back to Squire art (1). Pixel Knight is not inserted into `LEVELS`.

NFT metadata: `pixel_knight` is a knight tier with image `knight-pixel.png`. Tier numbers 1..4 for Squire..Ascended do not move. The description says it does not graduate.

### 3.4 Not in this change

No payout flag, no env file, no migration, no change to Squire's enforced cap (101) or display cap (100), no paper-trading or revenue-model tiers.

## 4. Tasks

1. Publish the tier, the order, and `isScalingTier === false`.
2. Independent slot sale and mainnet quote path.
3. Art files and `artKey` / metadata.
4. Challenges, landing ("Challenges from $10"), admin filter, rules table.
5. Tests: rules, cap isolation, mainnet allow-list, funded size with no level-up, discount codes, free-Squire refusal.

## 5. Tests

- `packages/rules/test/published.test.ts` — $1,000 / $10 / $8, target $100, floor $940, not on the ladder.
- `packages/api/test/pixel-knight.test.ts` — cap 100 vs Squire, checkout, pass → funded $1,000 and no scale, codes.
- `packages/web/test/pixel-knight.test.ts` — order, art key, headlines.
