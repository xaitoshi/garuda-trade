# PRD: Calm perp trading demo

Version 1.0 · 2026-12-31 · Owner: Anthony (garuda.markets) · Status: visual mock on a new route

A founder asked to see what perp trading could look like if it felt calm. The reference is @eliakuratli's "I made options trading look calm": a soft blue heatmap, numbers only on the hovered cell, a crosshair, drag to build a structure with a pill, a minimal payoff line (red below breakeven, green above, dashed zero), a compact footer, light and dark, smooth motion, no flashing tickers.

This page translates that feel to Garuda perps. It is a mock for looking at. It does not replace `/terminal`, does not place orders, and does not call the API or a wallet.

## 1. What stays as it is

`/terminal` and every other existing page keep their layout, styles, and behaviour. The top bar, section tabs, and phone nav stay the shared chrome. `/calm` is a new route only. It is not added to the nav map, so Trade still opens the current terminal.

## 2. Route and files

- Route: `/calm` in `packages/web/src/App.tsx`.
- Page: `packages/web/src/pages/Calm.tsx`, with small presentational pieces beside it.
- Styles: `packages/web/src/calm.css`, scoped under `.pg-calm`.
- Math: `packages/web/src/lib/calmTrade.ts` (size from risk, leverage cap, payoff, rule floors).
- Challenge numbers come from `@garuda/rules`: Squire account size, 3% daily loss, 6% max drawdown.
- BTC / ETH / SOL leverage cap is 10x, the rulebook figure. The web app does not import the risk engine.

Mock data only. Mark price drifts slowly on a timer. The ladder sizes breathe slowly. Nothing polls a live book.

## 3. Screen

One card stack, generous spacing, soft rounded panels. Geist Pixel Circle for the mark and the key figures. Inter for labels. No decorative underlines. No glow behind type.

**Header.** Market (BTC, ETH, SOL), a quiet mark, the mock Squire equity, Calm mode, and light / dark.

**Price ladder.** Price levels down the side. Each row is a soft blue bar whose strength is resting size. Size and the full price print only on the row under the pointer or finger. A crosshair follows that row. This stands in for a flashing order book.

**Drag to build the trade.** Pointer down on a level sets entry. Drag up for a long (take profit follows the pointer, stop sits on the other side at one third of the reward distance, so the default is 3R). Drag down for a short. After release, the stop and target handles can be dragged on their own. A pill reads `Risk $50 to make $150` and the R multiple.

**Risk, not leverage.** The trader types or slides "Risk 1% of account". Size and implied leverage are computed and shown quietly. If the size would pass the 10x cap, size is cut to the cap and the risk figure updates.

**Payoff.** Under the ladder. Horizontal price axis. Red below breakeven, green above, dashed zero. Soft markers for liquidation and for the price where this position would use the rest of the daily loss budget. The line morphs when entry, stop, target, or risk changes.

**Rule bands.** A calm equity strip for the mock $5,000 Squire: daily floor at 3% ($150) and max drawdown at 6% ($300), both from `@garuda/rules`.

**Calm PnL.** A mock open position. Palette is muted. Numbers ease rather than jump. Calm mode hides the live PnL until the demo position is closed.

**Details.** Funding, open interest, and fees stay behind a tap. On screen by default: entry, stop, target, size, risk.

**Place (demo).** Shows a toast that this is a demo. No network call.

## 4. Layout

Desktop 1440×900 and phone 390×844. `document.documentElement.scrollWidth` must be at most `innerWidth`. On the phone the ladder accepts touch drag (`touch-action: none` on the ladder only). Bottom padding clears the existing phone nav.

## 5. Out of scope

Order placement, API writes, wallet actions, live market data, changing the terminal, adding `/calm` to the site nav, deploy.
