# PRD: Chart position close and reverse

Version 1.0 · 2026-12-20 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/ai-agent-competition-8a89`

Anthony asked, verbatim: "an improvement to make: reverse position, and a close position button on the chart, for faster execution"

A trader with an open position should be able to flatten it or flip it from the chart, without opening the close dialog or retyping the ticket. The same reverse action sits on the Positions row so the table and the chart agree.

## 1. What stays as it is

The Positions row still has Limit and Market. Both still open the close dialog, which can close part of the position. Dragging TP or SL off the position chip is unchanged. The entry price line and its axis label stay. A Pixel Knight enrolled in the AI Agent Competition still cannot trade from the web terminal (`competition_api_only`).

There is no separate close route today. A full close is `POST /challenges/:id/orders` with `type: "market"`, `reduceOnly: true`, and size equal to the open position. The chart Close button uses that same order. Reverse is the new route, because a close followed by a second client order can leave the account flat if the tab dies between the two calls, and the old stop can fire on the new side.

## 2. Chart buttons

While the charted market has an open position, the entry chip shows two compact buttons after TP and SL:

- Reverse, labeled `⇄`, tooltip and accessible name `Reverse position`.
- Close, labeled `×`, tooltip and accessible name `Close position`.

Both are real buttons. Pointer down on either one does not pan or zoom the chart and does not start a TP or SL drag. The chip stays on the left of the plot, clear of the price axis. Hover brightens the button. While a close or reverse for that market is in flight, both buttons disable and the pressed one shows a spinner. A second click does nothing.

Close sends one reduce-only market order for the whole position. On a fill, the chip disappears and a toast says the position closed. On a rejection, a toast shows the reason and the position stays.

## 3. Reverse

`POST /challenges/:id/positions/:market/reverse`

```json
{ "side": "long" }
```

`side` is the side the trader saw. The stub server (`pnpm web:stub`) mounts the same API, so the route is available on localhost with no extra stub path.

One request, one challenge lock:

1. The account must be active and tradable. An archived or non-active account is refused before anything is cancelled.
2. `:market` must have an open position. No position is `no_position`.
3. If `side` does not match the open position, the call is `position_changed` and nothing is sent. A double click that arrives after the first reverse finished therefore cannot flip the new position back.
4. Every open reduce-only order on that market is cancelled first: take profit, stop loss, and any other reduce-only rest. Resting entry orders that are not reduce-only stay. The cancelled stops cannot fire on the reversed side.
5. The position closes at market, reduce-only, for the whole base size.
6. If that close breaches the account, or the account is otherwise no longer active, the opposite side is not opened. The response says the position closed and the reverse did not. No new orders are left.
7. If the account is still active and flat, the opposite side opens at market for the same base size (`long` becomes `short`, `short` becomes `long`).
8. If that open is rejected (margin, leverage, liquidity, market closed), the account stays flat, the reason is returned, and no phantom reduce-only orders are placed. Stops from the old side were already cancelled and are not restored.

The response includes `accepted`, `closed`, `reversed`, `reason` when not accepted, and the fresh account `state`.

`Idempotency-Key` replays a successful reverse for that challenge. A retry with the same key does not reverse twice.

The Positions row gets a Reverse button beside Market. It calls the same route and shows the same toast.

## 4. Errors the trader sees

| Reason | Meaning |
| --- | --- |
| `no_position` | That market is already flat. |
| `position_changed` | The position is no longer the side the button was drawn for. |
| `challenge_not_active` | The account cannot trade. If the close itself caused this, the position is flat and the reverse did not open. |
| leverage, margin, liquidity, market closed | The close may have filled. The toast says the reverse did not open, and the book is flat. |

## 5. Out of scope

Partial reverse, reversing every market at once, copying the old TP/SL onto the new side, and a trading-API (`/api/v1`) reverse route. Agents can already close and open with orders.
