# PRD: Evaluation profit-target level on the chart

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/chart-eval-pass-target-68f0` off `8df1a45` (live)

A trader asked for the chart of an open trade to show the price where that position's profit target would pass the evaluation. Example: a BTC short, and the take-profit area of the chart shows the price that would reach the evaluation's profit target. This adds one horizontal level. It does not place or move an order, and it does not change fees, routing, or any live-money flag.

## 1. What the level means

The level is the price at which **closing the whole open position on the charted market** brings the account's **closed balance** to the evaluation profit target.

It is not a promise that the evaluation passes. Path to Funded (rulebook section 9, `packages/risk-engine/src/path-to-funded.ts`) passes only when all four are true:

1. Closed balance is at least the profit target. Open profit does not count.
2. The book is flat. Nothing is closed for the trader.
3. At least 3 UTC trading days with an open or a close.
4. The best UTC day's realized profit is at most 50% of the sum of profitable days.

The marker covers rule 1 only, for this one close. The label says **Profit target**. It does not say "Pass". The tooltip states the other three gates.

The same 10% applies to every tier (`COMMON_RULES.profitTargetPct`). There is no second evaluation phase. The dollar target is `cents(startingBalance × 1.10)`, which is $500 on a Squire ($5,000), $1,000 on a Knight ($10,000), $1,500 on a Paladin ($15,000), and $2,500 on an Ascended ($25,000). Demo uses the same 10% of $5,000. Funded accounts have no profit target (`profitTargetPct` is null). The funded level-up figure is a different rule and is not drawn here.

## 2. What the trader sees

On the candle chart, while the conditions in section 4 hold, a gold horizontal line and a tag on the right:

`Profit target` `+$300.00` `94,000`

- The line is solid gold (`#e7c36a`). Take-profit tags stay dashed orange, stop-loss tags stay dotted red, entry stops stay dotted purple. The tag sits on the right. Order tags stay on the left, so the two do not cover each other.
- The tag is the same 22px, 11px, one-line chip as a TP/SL tag (`docs/prd/sl-tp-pnl.md`). The dollars are the closed profit still needed, in green, via the same `+$300.00` formatter. The price uses the market's existing formatter, including FX decimals.
- The tag is not an order. It has no grip and no cancel. It does not drag, and it does not take the pointer from a TP/SL tag. Dragging a TP or SL still re-prices that order.
- The tooltip: "Closing this whole position here reaches the profit target on closed profit. It does not pass the evaluation by itself. A pass also needs a flat book, the minimum trading days, and the best-day rule."
- The main terminal and the Farcaster desk use the same chart, so both show it. Phones use the same chart.

The level is included in the chart's price scale, the same way a resting order is, so a line inside the allowed band stays on screen.

## 3. How the price is computed

Closed balance is the account's `balance`: starting balance + realized PnL − fees already paid − funding already paid (`packages/sim-engine/src/account.ts`). The profit target compares that balance, not equity (`fundedProgress`, and the risk monitor's pass check).

```
gap  = targetBalance − balance
long price  = entry + gap / size
short price = entry − gap / size
```

`targetBalance` is `pathToFunded.targetBalance` when the server sends Path to Funded, otherwise `risk.targetEquity`. Both are the closed-balance target from `targetEquity`. `size` is the open position's absolute size. `entry` is that position's average entry.

A long's level sits above entry. A short's sits below entry. That price PnL equals `gap`, and it is the same function the TP/SL tags use (`bracketPnl`: `(exit − entry) × size`, sign flipped for a short).

Worked example. Squire, target $5,500. Closed balance already $5,200, so $300 is left. BTC short, entry 100,000, size 0.05. Level = 100,000 − 300 / 0.05 = 94,000. Closing the 0.05 at 94,000 realizes +$300 and the closed balance is $5,500. The same size as a long is 106,000.

### Fees

Fees already charged, and funding already accrued, are inside `balance`, so they widen or shrink the gap. The hypothetical exit fee is not in the price. The chart's TP/SL PnL does not include fees either (`docs/prd/sl-tp-pnl.md`). A market close pays the taker rate (3.5 bps of notional) and a resting close pays the maker rate (0.5 bps). The true fill needs a slightly better price than this line. The close might be either rate, so the line does not guess one.

### What does not move the line

For this position alone, marking it to a new price does not move the level. Open profit is not in the closed balance, and the close is measured from the entry, so equity and the mark cancel out:

`mark + (target − equity) / size = entry + (target − balance) / size`

when equity is balance plus this position's open PnL and nothing else. The level is recomputed whenever the account snapshot or the mark arrives. It moves when the closed balance changes (a fill, a fee, a funding payment) or when this position's size or entry changes. A mark change can only hide it, by the band in section 4. It does not slide it.

### One position per market

The engine stores one net position per symbol (average entry, signed size). A long and a short in the same market are already one position. The chart uses that net side and size. There is no second level for a same-market hedge.

A position on another market stays open, so its unrealized PnL does not count toward the closed target and is not part of this price. Closing only the charted position has to cover the whole remaining gap. If that price is outside the band below, the line is hidden: this position alone cannot reach the target in a sensible range.

Every symbol, including the FX pairs, uses this formula. That is how the simulator realizes PnL and how the TP/SL tags already estimate it, for EURUSD through AUDUSD as well as BTC.

## 4. When it shows and when it hides

Show only when every one of these is true:

- The account is an evaluation (`stage === "evaluation"`), including demo, and its status is `active`. Funded, passed, and wounded accounts hide it.
- Path to Funded says the profit target is not met (`targetMet` is false). With no Path to Funded payload, hide when `risk.targetProgressPct` is already 1, or when `risk.targetEquity` is null.
- The gap is finite and greater than zero.
- The charted symbol has an open position: size and entry are finite and greater than zero. No position on this market hides it, including when the only open positions are on other markets.
- The price is finite and greater than zero. A short that would need a negative price is hidden.
- The price sits within 2× of the entry or within 2× of the mark (inclusive). The mark is the live market price when the terminal has one, otherwise the position's mark. A level more than a double away from both is hidden, so a tiny position does not draw a line that flattens the candles.

The 2× band is `EVAL_TARGET_PRICE_SPAN` in `packages/web/src/lib/evalPassTarget.ts`.

## 5. Tasks

1. **Price.** Add `evalPassTargetPrice` and `evalPassTargetForAccount` in `packages/web/src/lib/evalPassTarget.ts`. Tests in `packages/web/test/eval-pass-target.test.ts`: long, short, an account that already has closed profit, target already met, no position on the charted market, plus funded, wounded, a non-positive price, a price outside the 2× band, and a second position on another market that must not affect the price.
2. **Chart.** Draw the level as a non-interactive guide on `PriceChart` (`packages/web/src/components/Chart.tsx`), same tag metrics as TP/SL, gold solid line, tag on the right, no drag and no cancel. Include the price in autoscale. Styles appended in `packages/web/src/pilot-terminal.css`.
3. **Terminal.** `packages/web/src/pages/Terminal.tsx` builds the guide from the challenge state and the selected symbol. The desk renders this same chart, so it gets the level with no second path.

## 6. Acceptance

- A long evaluation position shows the level above entry, at `entry + gap / size`, with the gap in green dollars.
- A short (a BTC sell) shows it below entry, at `entry − gap / size`.
- An account that has already banked part of the target uses the remaining gap, not the full 10%.
- The level is hidden when the profit target is already met, when the account is funded, passed, or wounded, when this market has no open position, when the price is not positive, and when the price is outside the 2× band.
- Another market's open position does not change the price.
- The level updates when a new account snapshot changes the closed balance, the size, or the entry. A mark change does not move it.
- The tag is not draggable and has no cancel control. A TP or SL tag on the same chart still drags.
- The label reads "Profit target" and the tooltip names the other three pass rules.
- FX markets use the same price formula and the market's own price formatter.
- Unit tests cover the long, the short, a partially profitable account, a target already met, and no position.
