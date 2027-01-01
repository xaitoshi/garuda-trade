# PRD: Hide and show the order book

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/orderbook-toggle-f569` off `cursor/phoenix-fx-markets` (`84245e9`)

A trader asked for the same control prop terminals already have: a toggle that closes the order book so the chart can use that space. Most traders are not trading size that needs the book on screen. This does not change orders, routing, or any live-money flag.

## 1. Current terminal layout

The trading terminal is `/terminal/:id` (`packages/web/src/pages/Terminal.tsx`, `main.pg-terminal`). The middle band is `.t-grid`.

| Width | What the trader sees |
| --- | --- |
| **1181px and up** | Three columns: chart (`.cc`, `minmax(0, 1fr)`), order book (`.bookp`, **270px**), order ticket (**360px**). The ticket wrapper is `display: contents`, so the ticket panel is the third grid item. |
| **821–1180px** | One column. The book is still mounted (the phone breakpoint is 820px) and stacks under the chart as a full-width panel, then the ticket. |
| **820px and under** | Phone stack. **Chart / Order Book / Recent Trades** are tabs inside the chart card. The side book is not mounted. The ticket is a bottom sheet opened from the Trade bar. The chart height is `clamp(240px, 40dvh, 360px)`. |

The book panel (`BookPanel`) is the depth ladder (9 asks, spread, 9 bids) and the recent-trades tape, switched by tabs on the panel. Clicking a price still fills the limit ticket.

The chart is `PriceChart` (lightweight-charts). A `ResizeObserver` on `.chart-host` calls `chart.resize`. On the desktop terminal the host is `height: auto` with a 440px minimum, so the canvas follows the box it is given. It does not grow on its own if that box stays 440px.

The Farcaster desk (`/m/desk`, `desk` on the same `Terminal`) forces the phone stack even when the window is wide. Inside `.mini-app`, `.t-grid` is `display: contents` and the chart is pinned at 280px. The book is the same Chart / Order Book / Recent Trades tabs. Funded accounts on the desk still do not get a ticket.

## 2. Toggle

A single preference: the side book is open or closed. Default is **open**, which is today's layout.

**Where it sits (wide and stacked, not the phone and not the desk):**

- In the chart header, in the desktop timeframe row (`.tf-d`), after the 5m / 15m / 1h / 4h / 1d chips. It stays in the header when the book is closed, so the way back does not disappear with the panel.
- On the book itself, a hide control at the right of the Order Book / Recent Trades tabs. Same action.

The header control reads **Book** while the book is open and **Show book** while it is closed. `aria-pressed` matches the open state. The accessible name is "Hide order book" or "Show order book".

**Closed:**

- The side `BookPanel` unmounts (it stops polling the tape).
- At 1181px and up, `.t-grid` becomes `minmax(0, 1fr) 360px`. The chart column takes the 270px the book released. The ticket stays 360px. Leaving the three-column template in place would drop the ticket into the 270px track.
- The chart card is a column flex so `.chart-host` fills the card, not a fixed 440px band under an empty panel. The existing `ResizeObserver` then resizes the canvas to that box. The canvas must match the host (no blank strip, no canvas left at the old width or height).
- At 821–1180px the book is a block under the chart, not a column. Closing it removes that block and raises the chart's minimum height to 720px so the chart grows into the vertical space.

**Open:** the three-column (or stacked) layout returns, and a price click in the book still sets the limit ticket.

## 3. Persistence

`localStorage` key `garuda.orderbook`. Values `shown` and `hidden`. Anything else, including a missing key, means shown.

Read it in the first render so a hidden book does not flash open. Write it on every toggle. If storage throws (private mode), keep the default shown and let the toggle work for the rest of the visit.

The choice is per browser, not per account or market. It is not sent to the API.

## 4. Phone and the Farcaster desk

The phone layout already hides the book until the trader opens the Order Book or Recent Trades tab. The new control is not added there, and the stored preference does **not** remove those tabs. A trader who hid the book on a laptop can still open it from the tabs on a phone. Widening the window applies the saved side-book choice again.

The desk stays on that phone stack. No Book button, no change to the 280px chart, no change to the trade sheet. `display: contents` on the desk grid is left as it is, so a `data-book` attribute on `.t-grid` cannot turn the desk back into columns.

## 5. Acceptance

1. On a wide terminal the book is open by default, between the chart and the ticket, as today.
2. **Book** in the chart header, and the hide control on the book, close it. The chart column is wider by the book's 270px, the ticket stays put, and the candle canvas fills the new chart box (width and height follow the host).
3. **Show book** in the same header spot opens it again. The 270px column returns. A book price still sets the limit price.
4. Reload keeps the choice. A new browser with no key shows the book.
5. At 821–1180px, closing the book removes the stacked panel and the chart gets taller (720px minimum). Opening it puts the panel back.
6. At 820px and under, Chart / Order Book / Recent Trades still switch the card. There is no second toggle. The chart height clamp is unchanged.
7. The Farcaster desk (`/m/desk` inside `.mini-app`) still stacks, still shows the three tabs, and still pins the chart at 280px. Hiding the book on the main terminal does not remove the desk tabs.
8. No order is placed by the control. No env flag, live-routing flag, or deploy changes.

## 6. Out of scope

- Dragging a splitter, or remembering a custom book width.
- Hiding the order ticket.
- A different book on the phone from the one on the desktop.
- Deploying, touching a VPS, or changing `FUNDED_LIVE_ROUTING` and the other live-money flags.
