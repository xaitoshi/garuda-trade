# PRD: Profit target on the chart without flattening the candles

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec, then build off `ec32448` (live)

A trader reported that the evaluation profit target, added in `4542568` (`docs/prd/chart-eval-pass-target.md`), compresses the candles. On a BTC long the gold line sits far above the bars, and the chart zooms out vertically to include it. Two local renders of the same saved candles show it: a $2,500 example (target 53,154) and a $1,000 example (target 66,443). Without the line, the candles fill the plot.

This keeps the level visible and gives the price scale back to the candles. It does not place or move an order, and it does not change drag-and-drop TP/SL, the TP/SL PnL tags, the size toggle, fees, routing, or any flag.

## 1. What was verified

`PriceChart` stretches the candle scale in `autoscaleInfoProvider` (`packages/web/src/components/Chart.tsx`). Before the profit target, that list was the resting orders only (TP, SL, stops, limits), so those tags stay on screen. `4542568` appended the profit-target guide to the same list. The guide is not a lightweight-charts price line. The library's own autoscale is the visible candle high and low. Custom price lines (the entry and the breach mark) are not part of it.

The drag-and-drop TP/SL change in `ec32448` does not add a price to that list. The position chip and the drag preview are placed from `priceToCoordinate`. They are not the cause.

The 2× band in `evalPassTargetPrice` still hides a level beyond a double of the entry and the mark. Both reported targets are inside that band (53,154 and 66,443 against an entry near 44,295), so the band does not stop this zoom-out. The band stays as it is. This change does not hide a target the chart shows today.

## 2. What the trader sees

The rules for whether a target exists are unchanged (`evalPassTargetForAccount`): evaluation only, status active, profit target not yet met, a positive gap, an open position on the charted market, a positive price inside the 2× band. Funded, passed, and wounded accounts still show nothing. The desk and the phone use this same chart.

The price scale fits the visible candles, plus the same resting-order prices as before the profit target. The guide price is not an input to that range.

- **Target inside the plot.** The solid gold line and the right-hand tag stay as they are today: `Profit target`, the remaining closed profit in green (`+$500.00`), and the price in the market's formatter. No grip, no cancel, no drag. The tooltip is unchanged. Order tags stay on the left and still take the pointer.
- **Target above the plot.** No line across the chart. The same gold chip pins to the top edge of the plot, with an upward arrow, the label, the remaining profit, and the target price.
- **Target below the plot.** The same chip pins to the bottom edge, with a downward arrow. A short whose target is under the visible bars uses this.
- **Zoom and scroll.** The choice is the plot coordinate of the target, every frame. If the trader zooms the price scale until the target enters the plot, the line returns. If they zoom back, the chip returns. A resting TP or SL that already stretches the scale can bring the target into the plot. That is the order behavior from before this feature, not a new stretch for the target.

The chip is the existing 22px tag. It is not a second control. It does not drag and it does not cover the left-hand order tags.

## 3. Tasks

1. **Placement.** `evalTargetPlacement` in `packages/web/src/lib/evalPassTarget.ts`. Given the target's pixel on the plot and the plot height: `line` when it falls inside, `above` when it is past the top, `below` when it is past the bottom. Undefined until the plot has a height. Tests in `packages/web/test/eval-pass-target.test.ts`.
2. **Chart.** Stop passing guide prices into `autoscaleInfoProvider`. Orders stay. When the placement is `above` or `below`, pin the chip and do not draw the line. Styles appended in `packages/web/src/pilot-terminal.css`.
3. **No other surface.** `Terminal.tsx` already builds the guide. It does not need a new prop. The API, env, and flags stay as they are.

## 4. Acceptance

- With the reported examples (target far above the BTC candles), the candle bodies are as tall as they are with no profit target, and the gold chip is still on screen at the top with the target price and the remaining profit.
- A target inside the visible plot still draws the gold line and the tag, and it does not move the scale.
- A target below the plot pins the chip to the bottom edge.
- Resting orders still stretch the scale. Dragging a TP or SL, the PnL on those tags, and the position chip are unchanged.
- The target is still absent for funded, passed, and wounded accounts, when this market has no position, and when the price is outside the 2× band.
- Web only.
