# PRD: Terminal chart styles — Default, Dotted, ASCII

Version 1.0 · 2026-12-21 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/chart-themes-a94e` off `cursor/ai-agent-competition-8a89` (`1f383f6`)

A trader asked, verbatim: "Can we implement both the dotted charts that u alrdy did and this ascii chart design to Garuda? So by default it is the normal chart but in the user’s profile settings they can toggle chart for default, dotted or ascii"

The `/terminal` candle pane keeps the current candlestick chart as the default. Two optional display modes sit on the same Lightweight Charts engine: an LED dot-matrix chart, and a monochrome ASCII density-gradient chart. The trader picks the mode in profile settings. Orders, risk, and the rest of the terminal stay as they are.

## 1. What stays as it is

`PriceChart` (`packages/web/src/components/Chart.tsx`) remains the terminal chart. Lightweight Charts still owns time, price, pan, zoom, the right price axis, the time axis, and the crosshair. Overlay tags stay HTML, positioned every frame from `priceToCoordinate`, so they stay pixel-aligned in every mode:

- Position chip: `Long` / `Short`, `Net` PnL, `[TP]` `[SL]` `[⇄]` `[×]`
- Draggable `TP` and `SL` tags, with live PnL and cancel
- Gold `Profit target` guide, including the off-scale pin
- `BREACH` price line and axis label

Timeframes `5m` `15m` `1h` `4h` `1d`, symbol switching, live ticks, history prepend, and `onNeedMore` are unchanged. Called It and the other non-terminal charts stay on the library with no theme layer.

There is no new API route and no database column. The preference is per browser.

## 2. Three display modes

| Stored value | Control label | What the pane shows |
| --- | --- | --- |
| `default` | Default | Today's candlestick chart, volume histogram, and 10-bar average. This is the default for every browser with no stored choice. |
| `dotted` | Dotted | LED dot-matrix chart on the same coordinates. |
| `ascii` | ASCII | Monochrome ASCII density-gradient candlestick chart. |

Anything other than `dotted` or `ascii`, including a missing key, is `default`.

### 2.1 Shared overlay engine

When the mode is `dotted` or `ascii`:

- Native candlestick, volume, and average-line visuals hide. The series stay mounted so the price scale, autoscale (including resting-order prices), and coordinate mapping stay active.
- A HiDPI `<canvas>` (`devicePixelRatio`) covers the chart pane only. `pointer-events: none`, so pan, zoom, axis drag, and overlay drags still hit Lightweight Charts and the HTML tags.
- The canvas redraws on visible-range change, candle or live-tick updates, crosshair move, and resize.
- Background of the plot is `#09090b`. The right price axis and the time axis stay the library's, so labels stay readable on every mode.

### 2.2 Dotted (LED dot-matrix)

Review on 2026-12-21: the first pass put too many dots on the pane. The dotted chart stays airy and readable as a trading chart.

- Plot background `#09090b` with very subtle dark hairline grid lines. No full-pane unlit LED wallpaper.
- Round dots on a vertical pitch of about 10px (allowed 9–11px). Lit dots carry a subtle glow. Negative space stays around every candle.
- Each candle is a sparse vertical stack of body dots: up `#4ade80`, down `#f87171`, close tip `#e4e7ff`, plus a thin wick. At most one faint echo dot sits just below the close. There is no full-height fill under the price curve.
- The live latest price is a bright ember `#ff541b` LED.
- Volume is a short, dim LED histogram (about 15% of pane height, opacity about 0.52) with a dashed ember `avg` reference line.

### 2.3 ASCII (monochrome density chart)

Faithful to the requested reference:

- Near-black `#09090b` with a subtle dot / crosshair grid.
- Top-center monospace header inside the pane: `[ BTC-PERP · MARK ]  78,485.23  +0.74%`. The symbol, mark, and 24h-style change come from the live terminal. Positive change is green, negative is red.
- Candle bodies are crisp bright white with 1px vertical wicks.
- Under the close contour, monospace glyphs `@ # % * + = - : .` fade from bright `#e4e4e7` near the bodies down to dim `#27272a` near the bottom of the price pane.
- Volume is stacked `▓` / `▒` / `░` (or stepped monochrome blocks) with a dashed ember `avg` line labeled `avg` on the right.
- Hover shows a badge with timestamp and price, for example `17 Dec 00:00  78,508.00`.

## 3. Profile settings toggle

A **Chart style** segmented control, `Default` | `Dotted` | `ASCII`, appears in two places:

1. The Account dropdown (`AccountMenu.tsx`) in the top bar, after the trader is signed in.
2. The `/social` Profile tab, on the signed-in trader's own profile, in a **Profile settings** section.

Switching updates `/terminal` immediately. No reload. The control uses `aria-checked` / radio semantics. The accessible name of the group is `Chart style`.

## 4. Persistence

`localStorage` key `garuda.chartTheme`. Values `default`, `dotted`, `ascii`.

Read on first paint so a stored Dotted or ASCII pane does not flash the default candles. Write on every toggle. If storage throws (private mode), keep `default` and let the toggle work for the rest of the visit.

A lightweight store notifies every mounted subscriber in the same tab (`AccountMenu`, Social profile, `PriceChart`). Other tabs pick up the `storage` event. The choice is per browser, not per account or market. It is not sent to the API.

## 5. Acceptance

1. A fresh browser opens `/terminal` on the default candlestick chart.
2. Account → Chart style → Dotted redraws the pane as the LED chart. Pan, zoom, timeframe, axis, crosshair, and the position / TP / SL / Profit target / BREACH overlays still work and stay aligned.
3. ASCII shows the header, white candles, density glyphs, shaded volume, `avg` line, and hover badge. The same overlays stay interactive.
4. Default restores the original candles. Reload keeps the last choice.
5. The same control on the trader's Social profile writes the same preference.
6. `pnpm test`, web `tsc --noEmit`, and the web production build with `VITE_MINIAPP_TRADING=1 VITE_FARCASTER_WALLET=1` succeed.

## 6. Out of scope

- Per-account or server-synced chart style.
- Restyling Called It or admin charts.
- Changing overlay colours, drag rules, or order placement.
- Deploying, touching a VPS, or changing live-money flags.
