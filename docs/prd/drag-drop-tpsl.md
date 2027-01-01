# PRD: Drag-and-drop stop loss and take profit

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/chart-eval-pass-target-68f0` (4542568, live web)

A trader asked, verbatim: "Kindly add drag and drop SL and TP placement. Most of the traders place orders at key levels where price can move very fast, we don't get time to add TP/SL while ordering, if price shoots negatively then we can incur unwanted loss."

The reference is the Bybit desktop chart. The open position line shows Net PnL and a TP button. Hovering the button says "Drag to set a Take Profit". Dragging pulls a preview line with the projected result, for example "TP +8.03% / +$42.16". Releasing places the take-profit line, which shows size, projected profit, and an X to cancel. A stop-loss line is red and shows size, projected loss, and an X. The clip does not show dragging a stop out, and it does not show setting either price before the order fills. This spec adds the stop-loss handle the same way as take profit, and it lets a resting order carry both before it fills.

Two interactions:

1. Drag a take profit or a stop loss off the open position line. Releasing places the working order immediately.
2. Drag a take profit or a stop loss off a resting or pending entry. The entry keeps those prices, and they become working orders when the entry fills.

## 1. What stays as it is

After an entry fills, take profit and stop loss already show as draggable tags with PnL: dashed orange TP on the left, dotted red SL on the left, each with a cancel. Dragging one re-prices it by placing a new order and cancelling the old one. The gold "Profit target" line on the right (commit 4542568) stays a guide: no grip, no cancel, no drag. The size-unit toggle still converts the ticket's typed size and still sends base size. FX markets keep their price decimals and the same PnL formula, `(exit − entry) × size`, sign flipped for a short.

The ticket checkbox "Take profit / Stop loss" still sends `takeProfit` and `stopLoss` on the entry. This chart work does not remove that path. It covers the case the ticket is too slow for: the order is already resting, or the position is already open, and the trader pulls the level off the chart.

The engine order type is unchanged. It still has no bracket fields. `ChallengeService` already stamps `takeProfit` and `stopLoss` on the order after submit, and `attachTakeProfits` already places a reduce-only limit and a reduce-only stop for each new fill of that order. A flat book still cancels the other reduce-only order. No new order type, no parent id, no OCO id.

## 2. Drag off the open position line

While the charted symbol has an open position, an HTML chip sits on the existing entry line (the lightweight-charts price line stays, including its axis label). The chip is not a second line. It shows the side and the position's unrealized PnL as Net PnL (`Net +$42.16` / `Net -$21.10`), then two buttons, TP and SL.

- Hovering TP shows "Drag to set a Take Profit". Hovering SL shows "Drag to set a Stop Loss". The hint is a tooltip on devices that hover. The button letters are always visible, so a finger does not depend on hover.
- Pointer down on a button does not move the entry. A drag starts after the pointer moves 3px vertically, the same threshold as dragging an existing tag. A tap places nothing.
- While the pointer moves, a preview line follows the price under the cursor. The tag reads `TP +8.03% / +$42.16` or `SL -2.00% / -$21.10`: the kind, the percent of entry, and the fee-free dollars from `bracketPnl` at the position size. The price uses the market formatter, including FX decimals.
- Releasing on a valid price places the working order, the same orders Protect Position already places:
  - Take profit: opposite side, `type: "limit"`, `limitPrice` at the release price, `reduceOnly: true`, size = the whole position.
  - Stop loss: opposite side, `type: "stop"`, `triggerPrice` at the release price, `reduceOnly: true`, size = the whole position.
- If that side already has a working order (`protectionOf`), the new order is placed first. The previous one is cancelled only after the new one is accepted. A rejected place leaves the old order.
- Releasing on an invalid price, or releasing without a 3px move, places nothing. The chart shows the reason in the existing order error line.
- After a successful place, the preview disappears and the existing TP or SL tag takes over: size, PnL, drag to re-price, X to cancel. Those tags are unchanged.

The position chip stays after a TP or SL exists, so the other side can still be dragged out, and a new drag replaces that side.

## 3. Attach TP/SL to an order before it fills

A resting entry is a non-reduce-only limit or stop that is still open, with remaining size. Its chart tag (Buy, Sell, Buy stop, Sell stop) gains the same TP and SL buttons. Grabbing the tag itself still re-prices the entry, as it does today. Grabbing a button drags out a bracket instead.

The preview uses the order's own price as the entry: the limit price, or the stop's trigger. The size is the order's remaining size, not the open position. The projected PnL is the fee-free result if that remaining size fills at the order price and then exits at the preview price.

Releasing on a valid price stores the level on that order. It does not place a reduce-only order yet, and it does not change the order's price, size, side, or id. The chart draws the stored level immediately, in the same colours as a working tag:

- Take profit: dashed orange, on the left, label `TP {remaining}`, PnL against the order price, and an X.
- Stop loss: dotted red, on the left, label `SL {remaining}`, PnL, and an X.
- The tag says "on fill" so it is not mistaken for a working order. Dragging it changes the stored price. The X clears that price and leaves the other one in place.

When any of that order later fills, `attachTakeProfits` places the reduce-only children for the filled size, which is the behaviour already shipped. Each partial fill adds children for that fill only. The stored prices stay on the parent, so the unfilled remainder still shows the pending lines. After the parent is no longer open, the pending lines go away and only the working tags remain.

The ticket path is the same storage. A bracket typed before submit and a bracket dragged on afterwards are the same two fields.

### Why this is an API change

The fields and the fill hook already exist. What does not exist is a way to write them onto an order that was placed without them. Replacing the resting order (place a new one, cancel the old) would change its id and can cross the book or lose the price in a fast market, which is the failure the trader described. The chart therefore calls a new route that only edits the two fields.

`PATCH /challenges/:id/orders/:orderId/bracket`

```json
{ "takeProfit": 110.5, "stopLoss": null }
```

- A positive number sets that price.
- `null` clears it.
- A missing field leaves it unchanged.
- The order id, limit, trigger, side, and size stay as they are.
- The response is the same shape as placing an order (`accepted`, `reason`, `order`, `state`). An invalid price is HTTP 422 with `accepted: false`, and the order is unchanged. An unknown id is 404, the same as cancel.

Persistence: `orders.take_profit` and `orders.stop_loss` already exist (migrations 012 and 013). The insert already writes them. The conflict update previously refreshed only remaining, status, reject reason, and `updated_at`, so a later edit would not stick, and the save cursor ignored bracket-only edits. The conflict update now writes the two columns, and the save cursor includes them. No new migration.

The engine is not in this path. A deploy needs an API process restart as well as the web swap. The worker process is that API process. Position-line drags alone would work on a web-only swap, because they use the existing place-order route. Pending-order drags need the new route, and a restart is what makes a stored bracket survive the restart. No environment variable and no live-money flag changes.

Live funded routing still rejects a bracket with `live_routing_bracket_unsupported`, on place and on this patch. Clearing a stored price is still allowed. Reduce-only orders cannot carry a bracket. A market order has no resting entry and cannot either.

## 4. Validation

Prices must be finite and greater than zero.

**Resting order.** Compared with the order's limit or trigger, the same rule the server already uses on place:

| Entry | Take profit | Stop loss |
| --- | --- | --- |
| Buy (long) | above the order price | below the order price |
| Sell (short) | below the order price | above the order price |

A wrong side returns `take_profit_wrong_side` or `stop_loss_wrong_side` and writes nothing. The chart checks the same rule before the request and shows "Take profit must be above the order price" (and the short / stop-loss mirrors).

**Open position.** The working order has to rest, so the check is stricter than the entry side alone. A reduce-only limit on the wrong side of the mark fills immediately, and a stop on the wrong side of the mark is `stop_would_trigger`.

| Position | Take profit | Stop loss |
| --- | --- | --- |
| Long | above the entry and above the mark | below the entry and below the mark |
| Short | below the entry and below the mark | above the entry and above the mark |

The chart refuses the release locally in that case. If the mark moves between the release and the response, the server's existing order checks still apply and the error line shows the reason. The old protection is cancelled only after an accepted place.

Empty, zero, and wrong-side releases do not place and do not clear an existing level. Clearing is the X on a line that already exists.

## 5. Mobile and touch

Phones and the Farcaster desk use the same chart. `mobile` is still `max-width: 820px` or the desk, and the ticket stays in the bottom sheet.

Both gestures use Pointer Events, so a finger and a mouse share one path. The buttons and the preview use `touch-action: none` so the page does not scroll during the drag. Chart scroll and scale are turned off for the gesture and restored on pointer up or cancel, including when the release is invalid.

There is no long-press and no second gesture. The TP and SL letters are the affordance when hover does not exist. On a coarse pointer the buttons grow to at least 32px tall and 36px wide. A tap without a vertical move places nothing, so a scroll that starts on the chip does not set a price. The 3px threshold is the same as the existing tag drag.

## 6. Edge cases

- No position on this symbol: no position chip. Resting orders on this symbol still offer TP and SL.
- A position and a resting entry on the same symbol: both chips show. The position drag protects the open size now. The order drag protects later fills of that order. They are not linked.
- Partial fill: children appear for the filled size, and the pending lines stay on the remainder at the same prices. The working tag and the pending tag can share a price. Working tags are drawn above the profit-target guide. Pending tags use the same left-side layout and say "on fill".
- Replacing a working TP or SL never cancels the other side.
- Cancelling a pending TP does not clear the pending SL.
- The parent fill still pairs the children the way it does today: when one closes the position, the flat book cancels the other reduce-only order. There is still no parent id. A manual close of the position still cancels every reduce-only order on that symbol.
- Another symbol's orders are not drawn and cannot be edited from this chart.
- The profit-target guide does not receive the drag and does not take the pointer from a TP or SL button.
- Demo, evaluation, and simulated funded accounts can use both gestures. Live funded routing keeps the existing bracket refusal.
- Size unit and FX: the chart does not read the ticket's USD or base toggle. Position size and order remaining are base size. Prices go through `px(symbol)`.

## 7. Tasks

1. **Rules.** `packages/web/src/lib/dragBracket.ts`: side checks for a position and for an order, the preview string, pending lines, entry anchors, and pending-id parsing. Tests in `packages/web/test/drag-bracket.test.ts`, including a long, a short, a mark that has moved through the entry, an FX price, and a resting order's remaining size.
2. **Chart.** Position chip and TP/SL arm buttons, the drag preview, and TP/SL buttons on a resting entry tag. Pointer Events, 3px threshold, scroll locked during the gesture. Styles in `packages/web/src/pilot-terminal.css`. The existing order tags and the profit-target guide stay.
3. **Terminal.** `packages/web/src/pages/Terminal.tsx` places the position protection through the current place-order path, draws pending lines from `takeProfit` / `stopLoss`, and routes a pending tag's drag and cancel to the bracket route. The desk renders this chart, so it gets both gestures with no second path.
4. **API.** `PATCH /challenges/:id/orders/:orderId/bracket` on `ChallengeService`, backward compatible. Persist the two columns on conflict. Tests in `packages/api/test/order-bracket.test.ts`: stored before the fill, children after the fill, wrong side writes nothing, clear one side, reduce-only rejected, a stop entry uses its trigger.

## 8. Acceptance

- An open long shows the position chip on the entry with Net PnL, a TP button, and an SL button.
- Dragging TP above the entry and the mark places a dashed orange reduce-only limit for the whole position. The tag shows size, projected profit, and cancel. Dragging it still re-prices it.
- Dragging SL below the entry and the mark places a dotted red reduce-only stop. The tag shows size, projected loss, and cancel.
- A short mirrors both sides.
- Releasing on the wrong side, or without dragging, places nothing and leaves an existing TP or SL in place.
- A resting limit or stop shows TP and SL buttons. Dragging one stores that price on the order and draws the pending line with size, projected PnL, and cancel. No reduce-only order exists until the entry fills.
- When that entry fills, the pending level becomes a working reduce-only order at the stored price for the filled size, and the other side is placed too when both were stored.
- Clearing the pending TP leaves the pending SL. A wrong-side patch leaves both fields as they were.
- The profit-target guide, the size-unit toggle, and FX price formatting still behave as they do on 4542568.
- A phone can drag either button. The page does not scroll during the gesture, and a tap does not place.
