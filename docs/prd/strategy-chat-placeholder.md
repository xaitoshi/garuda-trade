# PRD: Strategy chat placeholder

Version 1.0 · 2026-12-02 · Owner: Garuda web

Sits on `docs/prd/sandbox-chat.md`. UI only. It does not change order routing, checkout, payouts, env flags, the chat endpoint, or any live-money path.

## Problem

The empty sandbox chat shows four stacked example prompts above the input:

- Buy BTC when RSI < 30, 2% stop, 4% take profit, last 90 days
- ETH, 1h, last 30 days, 10/30 MA cross, 1.5% stop, Knight
- Breakout on EURUSD, 4h, 20 bar lookback, last 60 days
- Short SOL when RSI > 70, 3% stop, last 45 days

On a phone those chips take most of the panel. The trader has to scroll past them to reach the input.

## Outcome

One example at a time, drawn inside the empty input, plus client-side suggestions while the trader types. No extra network call.

## Behavior

### Rotating placeholder

1. Remove the stacked chips.
2. When the chat input is empty, show one example from the existing list as placeholder text inside the field.
3. Advance to the next example about every 3 seconds. The change is a short fade and a few pixels of vertical slide.
4. Stop advancing while the field is focused or holds text. Resume when it is blurred and empty again.
5. Accept the example that is currently showing into the input:
   - Desktop: Tab while the empty field is focused.
   - Phone and desktop: a "Use example" control.
6. Accepting fills the input. It does not send. The trader can edit, then Send.
7. `prefers-reduced-motion: reduce` disables the fade and slide. The text still advances on the same timer, with no animation.
8. A signed-out visitor sees the same one-line rotation under the sandbox reminder, not four chips. The input and "Use example" stay behind sign-in, same as today.

The one-line reminder stays: "Describe a strategy. This runs a sandbox backtest on candles. It never places an order."

### Suggestions while typing

Purely in the browser. No LLM, no `/v1/sandbox/chat` call for the list.

As soon as the input has text, show a compact list under the field (at most five rows) of matching strategy lines:

- The four full examples, when the text matches them.
- Short phrases: assets (BTC, ETH, SOL, EURUSD, and the other listed markets), timeframes, RSI / MA cross / breakout, a percent stop or take profit, a bar lookback, a day range, and tier names (Squire, Knight, Paladin, Ascended).

The highlighted row also completes inline as dim ghost text when that row starts with what was typed.

Keyboard, when the list is open:

| Key | Action |
| --- | --- |
| Up / Down | Move the highlight, wrapping at the ends |
| Enter or Tab | Put the highlighted row into the input |
| Escape | Close the list until the text changes |

Arrow keys do nothing to the list when it is closed, so the caret still moves. Enter with the list closed sends, as it does today. Shift+Tab moves focus and does not accept a row.

On a phone, a row is a tap target. Choosing a full example replaces the input. Choosing a phrase completes the word being typed, or appends the phrase.

Suggestions that are already in the text (a phrase the trader already wrote) are hidden. An empty input shows the rotating placeholder, not the list.

## Layout

Same dark panel, same type, same fire accent. The input keeps a two-line height so one wrapped example fits at about 390px and in the 340px desktop column. The list floats under the field, scrolls if needed, and does not cover the whole screen. The Chat / Form switch, the form, paper account, and API keys are unchanged.

## Non-goals

- Sending the example on accept. The old chips sent immediately; this fills the box.
- A model call, a new endpoint, or a change to parsing, backtests, or tool allowlists.
- Touching checkout, payouts, routing, or env flags.
- Deploying.

## Acceptance

- [ ] Empty signed-in chat shows one example inside the input, not four chips.
- [ ] The example advances about every 3 seconds, and holds still while the field is focused or not empty.
- [ ] Tab and "Use example" copy the visible example into the input and do not send.
- [ ] Reduced motion turns the fade and slide off.
- [ ] Typing shows at most five local matches. Up, down, enter, tab, and escape work. A tap inserts the row.
- [ ] Phone (~390px) and desktop stay inside the panel with no horizontal scroll.
- [ ] No diff in order routing, checkout, payouts, or env flags.
