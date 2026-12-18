# PRD: LED dot-matrix chart on `/terminal`

Version 1.0 · 2026-12-18 · Status: spec, then build off `da71fec` (`cursor/stale-book-deploy`)

Replace the lightweight-charts pane on `/terminal` with a live LED dot-matrix chart. The rest of the terminal keeps its type, color, and layout. Header, nav, account cards, order book, order ticket, positions, and combat log do not change. The 5×7 mark readout is drawn inside the chart canvas.

## 1. Goal

The candle pane reads as a lit display: a dim dot grid on `#101010`, a brightness-graded area under the close, green and red dot candles, a glowing bone close curve, and an ember dot on the live mark. Every overlay the terminal already draws stays, as a dotted LED line with the same tag.

## 2. Visual spec

- Background `#101010`. Unlit price dots `#1d1f24`. Unlit volume dots `#232428`. Pitch stays constant inside the pane (about 10.67px). Dots are round and snapped to the device pixel grid.
- Area under the close: dots from `#232428` toward `#e4e7ff`, brighter near the curve (`0.08 + 0.55 * t^2.2`), soft glow on the top row of that fill.
- Candles: muted wick dots, body dots `#3ddc97` (up) and `#ff5f6d` (down).
- Close: bone `#f2f0f0` dots with a white-blue glow, smaller connector dots between candles. The 10-bar average line is not drawn. The close curve is the series.
- Live mark: ember `#ff5f01` dot with a hot core, plus an ember dotted horizontal line.
- Readout, top of the plot only: `{SYMBOL} · MARK` in the chart's existing sans, the price in a 5×7 dot-matrix face, and the signed percent in green or red. No page font is added or restyled.
- Hover: a dark pill (time and close) and a dotted stem to the hovered candle.
- Volume: bottom-up dot columns, green or red with the candle, the peak column in bone, a dotted ember average line and an `avg` label.
- Right edge: price ticks, plus pills for the entry title, entry price, live mark, and breach. Bottom edge: time labels.
- Overlay lines are dotted LEDs: entry bone, TP `#f69f45`, SL and breach `#ff5f6d`, stops `#bbb4fb`, buy `#3ddc97`, sell `#ff5f6d`, profit target `#e7c36a`.
- HiDPI via `devicePixelRatio`. The canvas follows the pane on desktop and mobile.

## 3. Interaction

- Wheel on the plot zooms time around the cursor. Drag pans time. The price scale stays on autoscale until the trader zooms the right axis.
- Wheel or drag on the right axis zooms price and locks that scale. Double-click the axis clears the lock. Double-click the plot refits the latest window and clears the lock.
- Autoscale fits the visible candle high and low, plus resting-order prices. The profit-target guide, the entry, and the breach do not stretch the scale. A target past the top or bottom pins its chip and draws no line (`evalTargetPlacement`).
- While a TP, SL, or order tag is dragged, pan and zoom are locked. Release restores them.
- Opening a symbol or timeframe fits the latest window (about one candle per column, capped by the pane). Older history prepends without jumping. Parked on the live edge, a new candle stays in view. Scrolling near the oldest bars calls `onNeedMore`.
- Empty and failed candle states stay on the existing HTML overlays. The grid still paints behind them.

## 4. Preserved `/terminal` behavior

- Timeframes `5m`, `15m`, `1h`, `4h`, `1d`, symbol switching, and live mark updates through `applyTick`.
- Position chip (`Long` / `Short`, net PnL, TP and SL drag handles).
- Draggable TP, SL, stop, and entry tags, with live PnL, cancel, and pending-on-fill lines.
- Breach line and `BREACH` pill. Gold profit-target chip, including the off-scale pin.
- The desk still passes its pixel face into the chart's own axis, pills, and tooltip. Nothing outside the pane picks up that face or the dot font.

## 5. Tasks

1. View math in `packages/web/src/lib/dotMatrix.ts` (window, autoscale, pan, zoom, prepend, live follow) with unit tests.
2. Canvas painter in `packages/web/src/components/dotMatrixPaint.ts`.
3. `PriceChart` keeps its props and the HTML tags. It drops lightweight-charts for this pane only. Called It and the other charts stay on the library.
4. `Terminal` passes the symbol, mark, and percent into the readout. No other terminal markup changes.
5. Hide the old CSS dashed line on `.chart-wrap.led` so the LED line is the only one. Tag type and metrics stay.

## 6. Acceptance

- `/terminal` shows the LED chart with the overlays above, on desktop and a narrow pane.
- Dragging a TP or SL still reprices, previews PnL, rejects the wrong side, and does not pan the chart.
- A far profit target pins to the edge and does not flatten the candles. A target inside the window draws the gold dotted line.
- Timeframe and symbol changes refit. Scrolling back asks for more history. The live edge follows new candles.
- `pnpm test` passes. The web production build with `VITE_MINIAPP_TRADING=1` and `VITE_FARCASTER_WALLET=1` succeeds. No new root `tsc` errors.
- No deploy, no flag changes, and no API or server edits.
