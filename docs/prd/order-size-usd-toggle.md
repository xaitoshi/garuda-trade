# PRD: USD size toggle on the order ticket

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/order-size-usd-toggle-d46a` off `5601684` (live web)

A trader asked for a unit toggle on the order ticket: type a position in USD (for example 2000) instead of converting that into SOL by hand while the price moves. This does not change the order API, routing, or any live-money flag. The posted size stays in base units.

This branch is off `5601684` only. It does not include `cursor/phoenix-fx-markets` or `cursor/orderbook-toggle-f569`. The order-book hide (commit `1789022`) is landing on the same base and touches `Terminal.tsx`, `BookPanel.tsx`, and the chart rules in `pilot-terminal.css`. This change stays in the ticket, a new size helper, tests, and CSS appended at the end of `pilot-terminal.css`.

## 1. Current ticket

The Buy / Sell panel is `OrderTicket` (`packages/web/src/components/OrderTicket.tsx`), on `/terminal/:id` and, in the phone layout, inside the trade sheet. The Farcaster desk (`/m/desk/:id`) renders the same component in that sheet. Funded accounts on the desk still have no ticket.

Today the size field is one number in the market symbol (SOL, BTC, ETH, …) with the symbol as a suffix. The percentage rail under it calls `sizeForPct`: `pct × equity × the ticket's leverage ÷ mark`, then `roundSize`. That leverage slider is a sizing aid. It is not sent on the order. The server still rejects a base size that would push required margin over equity (`leverage_cap_exceeded`, rulebook §12, market cap from `leverageCap`). There is no separate min or max lot on the client beyond the size step: `sizeStep` is the largest power of ten worth at most about one dollar at the price (0.01 SOL near $100, 0.001 SOL near $140, 0.0001 ETH near $3,200, 0.00001 BTC near $78,000). `roundSize` always floors to that step.

Notional on the ticket is `size × entry`. Entry is the mark for a market order, the limit price once one is typed, and the trigger once one is typed. A stop with no trigger yet, and a limit with no price yet, use the mark.

## 2. Toggle

A two-part control sits in the size field, where the symbol suffix is now.

| Part | Label | Meaning |
| --- | --- | --- |
| Base | The market's base asset. SOL, BTC, ETH stay the symbol. A six-letter FX pair uses its base (EUR, GBP). USDJPY keeps the pair label, because its base is already USD. | The input is a base size, as today. |
| USD | `USD` | The input is a US-dollar notional. |

`aria-pressed` follows the active side. The group name is "Size unit". The field label is "Size" in base mode and "Size in USD" in USD mode.

Under the field, one line shows the other unit of the order that will be sent: `≈ 14.285 SOL` or `≈ $1,999.90`. It is hidden while the field is empty.

Switching the toggle converts the current figure instead of clearing it. Base → USD uses the rounded base size times dollars per unit. USD → base uses the same round-down conversion as submit. A value that is still on the percentage rail is recomputed from that percentage so the rail and the field stay on the same size. If there is no price yet, the typed text is left as it is.

## 3. Conversion

Dollars per one base unit:

- Markets quoted in USD (crypto, equities, commodities, EURUSD, GBPUSD): the order's entry price.
- Pairs whose base is USD (USDJPY on this build): `1`. The size is already in dollars. Multiplying by the JPY price would open a much smaller position than the trader typed.

Entry price, same rule as the ticket already uses for notional:

| Order | Price used to convert |
| --- | --- |
| Market | Mark. |
| Limit | The limit, once it is greater than zero. Until then, the mark, so the hint still moves. Submit still requires a limit. |
| Stop | The trigger, once it is greater than zero. Until then, the mark. A buy stop still has to sit above the mark and a sell stop below it. The stop is sized at the trigger because that is the entry the trader is aiming at. Margin is still checked by the server at the mark. |

In USD mode the typed number stays put while the mark moves. Submit converts at the price in the table at click time, so a $2,000 market order is $2,000 of the mark at that moment, not a stale SOL amount.

The percentage rail keeps its meaning in both modes: a share of buying power at the mark (`sizeForPct`). The field then shows that base size in the active unit. Dragging it, or moving the leverage slider while a percentage is set, updates the field. It does not live-rewrite the field on every mark tick, which is how the rail works today.

## 4. Rounding

USD → base is `floor((usd ÷ dollarsPerBase) ÷ step) × step`, using the existing `roundSize`. The step is taken from the same quoted price the engine already uses (the mark, limit, or trigger), including USDJPY.

After rounding, if float dust would make `base × dollarsPerBase` larger than the typed dollars, one more step is removed. The sent notional is therefore less than or equal to the typed USD amount (a fraction of a cent of float is allowed). A typed amount below one step becomes size 0.

Base mode still floors with `roundSize` at the mark, as submit does today. Estimates (order value, margin, slippage, breach) use that stepped size, so the ticket shows the size that will be posted.

## 5. Validation

- Size 0, or a USD amount that rounds to 0, does not enable Buy / Sell. The line under the field reads `Below the minimum size (0.01 SOL)` using that market's step.
- The posted body is still `{ size }` in base units. Whitelist, margin, leverage cap, reduce-only, stop side, and the sim are unchanged. `leverage_cap_exceeded` still surfaces on the ticket.
- The leverage slider is not a new cap. 100% is still `equity × chosen leverage` at the mark. The server cap remains the market cap.
- No client-side max is added that would reject an order the server would accept (reduce-only and flips stay the server's decision).

## 6. Persistence

`localStorage` key `garuda.sizeUnit`. Values `base` and `usd`. Anything else, including a missing key, means base.

Read it on the first render so the choice does not flash. Write it when the trader switches. If storage throws, keep the default for that visit and let the toggle work. The choice is per browser, not per account or market, and it is not sent to the API. It does not use `garuda.orderbook`.

## 7. Desktop, phone, desk

The control is inside `OrderTicket`, so the desktop column, the phone trade sheet (820px and under), and the Farcaster desk sheet all get it. No change to `Terminal.tsx`, the book, or the desk grid. Styling stays on the existing size field: 44px row, the same edge and type size as the Mid / Mark chips.

## 8. Acceptance

1. On SOL (and BTC, ETH) the size field opens in the base asset. The suffix is a SOL | USD control, SOL pressed. An empty field has no conversion line. The percentage rail still fills a base size.
2. USD pressed, type `2000` on SOL with a $140 mark. The step at that price is 0.001, so the line shows `≈ 14.285 SOL`. Order value is $1,999.90, which is at most $2,000.00. Buy / Long posts 14.285 SOL, not 2000.
3. A typed USD amount smaller than one step (at a $93 SOL mark, under $0.93) does not enable the button, and the line says it is below the minimum size (`0.01 SOL` at that price).
4. Switching SOL → USD converts the current size into dollars. Switching back floors to the step. The field is not cleared.
5. The rail at 25% sets the same base size in both modes. In USD mode the field shows that size in dollars. Moving leverage while the rail is set updates the field.
6. A limit order converts at the limit price. A stop converts at the trigger. With either price still empty, the hint uses the mark, and the existing limit / stop checks still block submit.
7. Reload keeps USD if that was chosen. A browser with no key opens on the base asset.
8. At 820px the trade sheet shows the same control. `/m/desk/:id` shows it too, because it mounts the same ticket. Funded desk accounts still have no ticket.
9. No order is placed by the toggle. No env flag, live-routing flag, or deploy changes.

## 9. Out of scope

- Changing `POST /orders` to accept a USD size.
- A USD field on Close position.
- Hiding the order book, or any FX market that is not already on `5601684`.
- Deploying, touching a VPS, or changing live-money flags.
