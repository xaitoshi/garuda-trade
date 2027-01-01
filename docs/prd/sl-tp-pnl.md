# PRD: Estimated PnL on stop loss and take profit

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec for the branch off `ae4cf4f`

A trader asked for PnL on the stop loss and take profit so they can size the order by how much they would lose or make. The chart already draws those orders as tags, and the position editor already shows a locked-in PnL. This adds the same estimate to the chart tags and to the order ticket before the order is sent. No fees, routing, or live-money flags change. Nothing here places an order.

## 1. Where SL and TP are set today

**Order ticket** (`packages/web/src/components/OrderTicket.tsx`), on `/terminal/:id` and on the Farcaster desk (`/m/desk/:id`), which renders the same ticket.

- A checkbox, "Take profit / Stop loss", opens two price fields side by side: TP price and SL price.
- The entry the ticket already uses for order value and for the right-side check is the limit price on a limit order, the trigger on a stop order, and the mark otherwise.
- A long TP must be above that entry and the SL below it. A short is the opposite. A wrong-side price shows the existing red note and the order cannot be sent.
- Reduce-only does not attach a bracket. The server is not sent a TP or SL on that order.
- Size is typed in base units (SOL, BTC, …). Submit floors it with `roundSize(size, mark)`. A separate in-flight change lets the trader type USD and converts that to this base size before submit. This estimate reads that base size.

**Open position** (`ProtectPosition.tsx`), opened from the TP/SL chip on a position row. Each row already shows the PnL and the percent from the position's entry. This keeps that row and points it at the same function as the chart and the ticket.

**Chart** (`Terminal.tsx` `chartOrders`, drawn in `Chart.tsx`). Resting orders for the selected symbol are tags on the candle chart. A reduce-only limit on the profit side of the mark is `TP {remaining}`. A reduce-only stop is `SL {remaining}`. The price is the bold number. The tag can be dragged to a new price. Entry limits and entry stops are tags too, and they are not brackets.

Phones and the desk use the same chart and the same ticket. The ticket is a bottom sheet. The desk forces that phone layout even when the window is wide.

## 2. What the trader sees

### 2.1 Chart tags

On each TP tag and each SL tag, the estimated dollars if that order fills, next to the size and the price:

`TP 2.0000` `+$48.20` `124.10`

`SL 2.0000` `-$21.10` `89.45`

Profit is green. A loss is red, with the minus sign. While the tag is dragged, both the bold price and the dollars follow the preview price, including when the preview crosses to the other side of the entry. Entry limits, entry stops, and a bracket with no open position in that symbol stay as they are.

### 2.2 Order ticket

Under the TP field, the estimated profit. Under the SL field, the estimated loss. Each line is the signed dollars and, when the column is at least 150px wide, the percent of entry. A long at 2 units, entry 100, TP 124.10 reads `+$48.20 · +24.10%`. The SL at 89.45 reads `-$21.10 · -10.55%`. The line updates as size, entry, or the price changes. An empty field shows nothing, not a zero.

### 2.3 Position editor

Unchanged on screen: signed dollars and the percent in the row header, green or red. It now calls the same function, with the position's entry and the position's size.

## 3. Formula

`PnL = (exit − entry) × size`, and the sign is flipped for a short. The percent is that move divided by the entry, times 100, with the same sign.

| Place | Exit | Entry | Size |
| --- | --- | --- | --- |
| Chart TP / SL tag | The tag price, or the drag preview while dragging | The open position's entry in that symbol | The order's remaining size |
| Ticket TP / SL | The price in that field | Limit price, stop trigger, or mark for a market order | The base size submit will send (`roundSize` of the ticket's base size) |
| Position editor | The price in that field | The position's entry | The position's size |

No figure is shown when the entry, the exit, or the size is missing, not finite, or not above zero.

On the ticket the figure is also hidden when:

- the price is on the wrong side of the entry (the red note already covers that)
- the order is reduce-only, because no bracket is attached
- a stop order's trigger is missing or on the wrong side of the mark, because there is no entry to measure from
- a limit order has no limit price yet

## 4. Fees and rounding

Fees are not in the number. The ticket still shows the maker and taker rates on their own line. A TP exit is a maker fill and an SL exit is a taker fill, and the entry has its own fee. Those are small next to the price move and are left out so the figure matches the chart formula: price difference times size.

Dollars are shown to the cent (`+$48.20`, `-$21.10`). The percent is two decimals. The calculation itself is not rounded before that. Chart tags show dollars only. The 22px tag does not fit a percent.

## 5. Layout

The chart tag stays one line (`white-space: nowrap`) at 11px, the same height as today, on desktop, on a phone, and in the desk. The dollar amount uses the existing green and red. While dragging, the tag fills with its own color and the amount switches to the dark text the price already uses, so it stays readable on orange or red.

The ticket puts the line under each input in the existing two-column row, top-aligned, tabular numbers, 12px. The percent is a separate span and is hidden when the column is narrower than 150px. The desktop ticket column is wide enough to show it. The phone sheet is wider per column, so it shows there too.

## 6. Acceptance

- A long chart TP shows a positive dollar PnL and a long SL shows a negative one, from `(tag price − entry) × remaining`.
- A short chart TP (price below entry) shows a profit and a short SL shows a loss.
- Dragging a tag updates the dollars with the preview price.
- The ticket shows the loss under the SL and the profit under the TP, and both follow size, side, and entry. Limit entry is the limit. Market entry is the mark. Stop entry is the trigger.
- Empty, zero, and wrong-side inputs do not show a number.
- The size is the base size that will be ordered.
- Desktop and a phone-width terminal both show the chart tags. The desk uses the same chart component.
- Unit tests cover the long and short chart-tag math and the ticket gates.
