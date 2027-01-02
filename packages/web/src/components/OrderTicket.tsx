import { useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "../lib/api";
import { useTerminalHost } from "../lib/terminalHost";
import { estSlippagePct, roundSize, sizeForPct, sizeStep, walkBook } from "../lib/trade";
import { baseFromUsd, baseUnitLabel, formatSizeInput, readSizeUnit, sizePrice, stepDecimals, usdPerBase, writeSizeUnit, type SizeUnit } from "../lib/sizeUnit";
import { clearLeverageLock, normSymbol, readLeverageLock, resolveTicketLeverage, sizeLeverageReadout, writeLeverageLock } from "../lib/leverageLock";
import { formatBracketPct, formatBracketUsd, ticketBracketEstimate, ticketEntryPrice } from "../lib/bracketPnl";
import { closedText, num, px, usd } from "../lib/format";
import type { ChallengeState, MarketView, Rules } from "../lib/types";
import { Lock } from "./Art";

type Tab = "market" | "limit" | "stop";

export function OrderTicket({ c, m, symbol, rules, onState, preset, sidePreset, sideToken = 0 }: { c: ChallengeState; m: MarketView | undefined; symbol: string; rules: Rules | undefined; onState: (s: ChallengeState) => void; preset?: { price: number; n: number }; sidePreset?: "buy" | "sell"; sideToken?: number }) {
  const [side, setSide] = useState<"buy" | "sell">(sidePreset ?? "buy");
  useEffect(() => {
    if (sidePreset) setSide(sidePreset);
  }, [sidePreset, sideToken]);
  const [tab, setTab] = useState<Tab>("market");
  const [sizeStr, setSizeStr] = useState("");
  const [unit, setUnit] = useState<SizeUnit>(() => readSizeUnit());
  const [pct, setPct] = useState<number | null>(null);
  const [lev, setLev] = useState(5);
  const [lockEpoch, setLockEpoch] = useState(0);
  const [limitStr, setLimitStr] = useState("");
  const [tpStr, setTpStr] = useState("");
  const [slStr, setSlStr] = useState("");
  const [trigStr, setTrigStr] = useState("");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [tpOn, setTpOn] = useState(false);
  const [levOpen, setLevOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // a price picked in the order book becomes a limit order at that price
  useEffect(() => {
    if (!preset) return;
    setTab("limit");
    setLimitStr(String(preset.price));
  }, [preset]);

  useEffect(() => {
    if (!levOpen) return;
    const close = (e: MouseEvent) => !(e.target as HTMLElement).closest(".lev-wrap") && setLevOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [levOpen]);

  const { placeOrder } = useTerminalHost();
  const cap = m?.maxLeverage ?? 10;
  const pair = normSymbol(symbol);
  const storedLock = useMemo(() => readLeverageLock(symbol), [symbol, lockEpoch]);
  const locked = storedLock != null;
  const leverage = resolveTicketLeverage(lev, storedLock, cap);
  const mark = m?.mark ?? 0;
  const typed = Number(sizeStr) || 0;
  const limit = Number(limitStr) || 0;
  const trigger = Number(trigStr) || 0;
  const entry = sizePrice(tab, mark, limit, trigger);
  // USD mode floors to the step at the entry price and never exceeds the typed dollars.
  // Base mode floors at the mark, which is what submit already did.
  const size = unit === "usd" ? baseFromUsd(typed, entry, symbol) : roundSize(typed, mark, symbol);
  const notional = size * entry;
  const taker = rules?.fees.takerFeeRate ?? 0.00035;
  const maker = rules?.fees.makerFeeRate ?? 0.00005;
  const fee = notional * (tab === "limit" ? maker : taker); // a triggered stop fills as a taker
  const slip = m && size > 0 && tab === "market" ? estSlippagePct(m, side, size) : 0;
  const long = side === "buy";
  const live = c.status === "active" && c.lifecycle === "active";
  const dailyLocked = Boolean(c.dailyLocked || c.risk.dailyLocked || c.lockOnFlatArmed);
  const dead = !live;
  const untradable = m ? !m.tradable : false;

  // Where the account would breach after this order: the buffer to the nearer floor, less the fee and the cost of
  // filling away from the mark, spread over the NET position in this market (what is already held plus this order).
  const breach = useMemo(() => {
    if (!(size > 0) || !(mark > 0)) return undefined;
    const held = c.positions.find((p) => p.symbol === symbol);
    const heldSigned = held ? (held.side === "long" ? held.size : -held.size) : 0;
    let q = long ? size : -size;
    if (reduceOnly) q = Math.sign(q) * Math.min(Math.abs(q), Math.sign(q) === -Math.sign(heldSigned) ? Math.abs(heldSigned) : 0);
    const exec = tab === "market" && m ? walkBook(long ? m.book.asks : m.book.bids, size).avg || mark : entry;
    const buffer = c.risk.bufferRemaining - fee - q * (exec - mark);
    const net = heldSigned + q;
    if (Math.abs(net) < 1e-12) return undefined;
    return Math.max(0, mark - buffer / net);
  }, [size, mark, c.positions, c.risk.bufferRemaining, symbol, long, reduceOnly, tab, m, entry, fee]);

  const priceForUnit = entry > 0 ? entry : mark;
  const showBase = (base: number, next: SizeUnit) => {
    if (next === "usd") setSizeStr(priceForUnit > 0 ? formatSizeInput(base * usdPerBase(symbol, priceForUnit), 2) || "0" : "");
    else setSizeStr(String(base));
  };
  const setSizeByPct = (p: number) => {
    setPct(p);
    showBase(sizeForPct(p, c.account.equity, leverage, mark, symbol), unit);
  };
  const setLeverage = (l: number) => {
    if (readLeverageLock(symbol) != null) return;
    const next = resolveTicketLeverage(l, undefined, cap);
    setLev(next);
    if (pct !== null) showBase(sizeForPct(pct, c.account.equity, next, mark, symbol), unit);
  };
  const toggleLock = () => {
    if (locked) {
      setLev(leverage);
      clearLeverageLock(symbol);
    } else {
      writeLeverageLock(symbol, leverage);
    }
    setLockEpoch((n) => n + 1);
  };
  const switchUnit = (next: SizeUnit) => {
    if (next === unit) return;
    if (pct !== null) showBase(sizeForPct(pct, c.account.equity, leverage, mark, symbol), next);
    else if (next === "usd") setSizeStr(priceForUnit > 0 && size > 0 ? formatSizeInput(size * usdPerBase(symbol, priceForUnit), 2) : typed > 0 ? "0" : "");
    else setSizeStr(size > 0 ? formatSizeInput(size, stepDecimals(priceForUnit > 0 ? priceForUnit : mark, symbol)) : typed > 0 ? "0" : "");
    setUnit(next);
    writeSizeUnit(next);
  };

  // The rail is a share of this pair's leverage. Recompute when the pair or that leverage changes, once this
  // market's price is in. Mark ticks do not rewrite the field.
  const sizedAt = useRef({ leverage, pair });
  useEffect(() => {
    const view = m?.symbol ? normSymbol(m.symbol) : "";
    if (!view || view !== pair) return;
    if (sizedAt.current.leverage === leverage && sizedAt.current.pair === pair) return;
    sizedAt.current = { leverage, pair };
    if (pct === null) return;
    showBase(sizeForPct(pct, c.account.equity, leverage, mark, symbol), unit);
  }, [leverage, pair, m?.symbol, mark, pct, unit, c.account.equity]);

  const tp = Number(tpStr) || 0;
  const sl = Number(slStr) || 0;
  const tpBad = tp > 0 && (long ? tp <= entry : tp >= entry);
  const slBad = sl > 0 && (long ? sl >= entry : sl <= entry);
  const limitBad = tab === "limit" && !(limit > 0);
  // a stop waits for the price to come to it: a buy stop above the mark, a sell stop below
  const stopBad = tab === "stop" && (!(trigger > 0) || (long ? trigger <= mark : trigger >= mark));
  // `size` is already the base size submit sends (the USD toggle converts it), so the estimate uses it as is.
  const orderedSize = size;
  const quote = ticketEntryPrice(tab, mark, limit, trigger);
  const bracketSide = long ? "long" : "short";
  const stopBlocked = tab === "stop" && stopBad;
  const tpEst = ticketBracketEstimate({ side: bracketSide, entry: quote, exit: tp, size: orderedSize, wrongSide: tpBad, reduceOnly, blocked: stopBlocked });
  const slEst = ticketBracketEstimate({ side: bracketSide, entry: quote, exit: sl, size: orderedSize, wrongSide: slBad, reduceOnly, blocked: stopBlocked });
  const sizeBad = !(size > 0);
  // The leverage on the button is a promise about size: past it the order is stopped here, not only at the market's cap.
  const maxNotional = c.account.equity * leverage, tooBig = !reduceOnly && notional > maxNotional * 1.005;
  const canSubmit = !busy && !dead && !(dailyLocked && !reduceOnly) && !untradable && !sizeBad && !tooBig && !limitBad && !stopBad && !tpBad && !slBad && Boolean(m);

  async function submit() {
    setBusy(true);
    setMsg(null);
    try {
      const withTp = tp > 0 && !tpBad && !reduceOnly;
      const withSl = sl > 0 && !slBad && !reduceOnly;
      const res = await placeOrder(c.id, {
        symbol,
        side,
        size,
        type: tab,
        limitPrice: tab === "limit" ? limit : undefined,
        triggerPrice: tab === "stop" ? trigger : undefined,
        reduceOnly: reduceOnly || undefined,
        takeProfit: withTp ? tp : undefined,
        stopLoss: withSl ? sl : undefined,
      });
      if (!res.accepted) {
        setMsg({ ok: false, text: res.message || reasonText(res.reason) });
      } else {
        let text = res.fills.length ? `Filled ${num(res.fills.reduce((a, f) => a + f.size, 0), 4)} ${symbol} @ ${px(res.avgPrice ?? mark, symbol)}` : tab === "stop" ? `Stop set: triggers at ${px(trigger, symbol)}` : "Limit order resting on the book";
        // the server places the TP (reduce-only limit) and SL (reduce-only stop) for whatever fills, now or later
        const prot = [withTp && `TP ${px(tp, symbol)}`, withSl && `SL ${px(sl, symbol)}`].filter(Boolean).join(", ");
        if (prot) text += res.fills.length ? ` · ${prot} set` : ` · ${prot} placed when it fills`;
        setMsg({ ok: true, text });
        setTpStr("");
        setSlStr("");
      }
      onState(res.state);
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  const label = long ? "Buy / Long" : "Sell / Short";
  const pos = c.positions.find((p) => p.symbol === symbol);
  // Typed amounts move the slider too.
  const pctNow = pct ?? Math.min(1, notional / Math.max(1, c.account.equity * leverage));
  const locksFirst = c.stage === "evaluation" || c.stage === "funded" ? c.risk.dailyRemaining < c.risk.drawdownRemaining : false;
  const margin = leverage > 0 ? notional / leverage : notional;
  return (
    <div className="panel tk" data-testid="order-ticket">
      <div className="tk-b">
        <div className="seg">
          <button type="button" className={`long ${long ? "on" : ""}`} onClick={() => setSide("buy")} data-testid="side-long">
            Buy / Long
          </button>
          <button type="button" className={`short ${!long ? "on" : ""}`} onClick={() => setSide("sell")} data-testid="side-short">
            Sell / Short
          </button>
        </div>
        <div className="tabs2">
          {(["limit", "market", "stop"] as const).map((k) => (
            <button type="button" key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
              {k[0]!.toUpperCase() + k.slice(1)}
            </button>
          ))}
        </div>
        <div className="tk-head">
          <div className="tk-row">
            <span>
              Cross margin
              <i className="tk-info" title="One margin pool per challenge account: every position shares the account's buffers.">i</i>
            </span>
            <span className="lev-wrap">
              <button
                type="button"
                className={`lev-btn${locked ? " is-locked" : ""}`}
                aria-expanded={levOpen}
                aria-label={locked ? `Leverage ${leverage} times, locked for ${pair}` : `Leverage ${leverage} times`}
                title={locked ? `Locked for ${pair}` : undefined}
                onClick={() => setLevOpen((o) => !o)}
                data-testid="leverage"
                data-locked={locked ? "true" : "false"}
              >
                {leverage}×
                {locked && (
                  <span className="lev-lock-ic" data-testid="leverage-locked" aria-hidden="true">
                    <Lock />
                  </span>
                )}
                <svg className="lev-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
              {levOpen && (
                <div className={`lev-pop${locked ? " is-locked" : ""}`} role="dialog" aria-label="Leverage" data-testid="leverage-popover">
                  <div className="tk-row">
                    <span>Leverage</span>
                    <b className="rail-val">
                      {leverage}
                      <small>×</small>
                    </b>
                  </div>
                  <div className="rail" style={{ ["--p" as string]: `${cap > 1 ? ((leverage - 1) / (cap - 1)) * 100 : 0}%` }}>
                    <div className="rail-dots" aria-hidden="true">
                      <span />
                    </div>
                    <input className="range" type="range" min={1} max={Math.max(cap, 1)} step={1} value={leverage} disabled={locked} onChange={(e) => setLeverage(Number(e.target.value))} aria-label="Leverage" data-testid="leverage-slider" />
                  </div>
                  <div className="ticks">
                    <span>1×</span>
                    <span>{cap}×</span>
                  </div>
                  <button type="button" className={`lev-lock${locked ? " on" : ""}`} aria-pressed={locked} onClick={toggleLock} data-testid="leverage-lock">
                    <Lock />
                    {locked ? `Unlock ${pair}` : `Lock ${leverage}× for ${pair}`}
                  </button>
                  {locked && (
                    <p className="lev-lock-note" id="lev-lock-note">
                      {pair} stays {leverage}×. Unlock to change it.
                    </p>
                  )}
                </div>
              )}
            </span>
          </div>
          <div className="tk-row">
            <span>{locksFirst ? "You can lose today" : "You can still lose"}</span>
            <b>{usd(c.risk.bufferRemaining, 2)}</b>
          </div>
          <div className="tk-row">
            <span>Current position</span>
            <b className={pos ? (pos.side === "long" ? "up" : "dn") : ""}>
              {pos ? `${pos.side === "long" ? "" : "-"}${num(pos.size, 4)}` : "—"} {symbol}
            </b>
          </div>
        </div>
        {(
          <>
            {tab === "stop" && (
              <label className="inp">
                <input inputMode="decimal" value={trigStr} placeholder={long ? "Trigger price (above mark)" : "Trigger price (below mark)"} onChange={(e) => setTrigStr(e.target.value.replace(/[^0-9.]/g, ""))} data-testid="stop-trigger" aria-label="Stop trigger price" />
                <button type="button" className="inp-btn" onClick={() => m && setTrigStr(String(m.mark))}>
                  Mark
                </button>
              </label>
            )}
            {tab === "stop" && trigger > 0 && stopBad && <p className="note dn">A buy stop triggers above the mark, a sell stop below it.</p>}
            {tab === "limit" && (
              <label className="inp">
                <input inputMode="decimal" value={limitStr} placeholder="Price" onChange={(e) => setLimitStr(e.target.value.replace(/[^0-9.]/g, ""))} data-testid="limit-price" aria-label="Limit price" />
                <button type="button" className="inp-btn" onClick={() => m && setLimitStr(String(m.mid))}>
                  Mid
                </button>
              </label>
            )}
            <div
              className="inp"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("button")) return;
                e.currentTarget.querySelector("input")?.focus();
              }}
            >
              <input
                inputMode="decimal"
                value={sizeStr}
                placeholder="Size"
                aria-label={unit === "usd" ? "Size in USD" : "Size"}
                onChange={(e) => {
                  setSizeStr(e.target.value.replace(/[^0-9.]/g, ""));
                  setPct(null);
                }}
                data-testid="size"
              />
              <span className="size-unit" role="group" aria-label="Size unit" data-testid="size-unit">
                <button type="button" className={unit === "base" ? "on" : ""} aria-pressed={unit === "base"} onClick={() => switchUnit("base")} data-testid="size-unit-base">
                  {baseUnitLabel(symbol)}
                </button>
                <button type="button" className={unit === "usd" ? "on" : ""} aria-pressed={unit === "usd"} onClick={() => switchUnit("usd")} data-testid="size-unit-usd">
                  USD
                </button>
              </span>
            </div>
            {typed > 0 && (
              <p className={`note size-equiv${size > 0 ? "" : " dn"}`} data-testid="size-equiv">
                {sizeEquiv(unit, size, entry, mark, symbol)}
              </p>
            )}
            <div className="rail-row">
              <div className="rail" style={{ ["--p" as string]: `${pctNow * 100}%` }}>
                <div className="rail-dots" aria-hidden="true">
                  <span />
                </div>
                <input className="range" type="range" min={0} max={100} step={1} value={Math.round(pctNow * 100)} onChange={(e) => setSizeByPct(Number(e.target.value) / 100)} aria-label="Size as a share of buying power" data-testid="size-pct" />
              </div>
              <b className="rail-val">
                {Math.round(pctNow * 100)}
                <small>%</small>
              </b>
            </div>
            <p className="note lev-readout" data-testid="leverage-readout" title="What this size is as a multiple of equity. 100% of the slider uses the leverage on the button.">
              {sizeLeverageReadout({ pct, notional, equity: c.account.equity, ticketLeverage: leverage, sized: size > 0 })}
            </p>
            <label className="check">
              <input type="checkbox" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} />
              <span>Reduce only</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={tpOn}
                onChange={(e) => {
                  setTpOn(e.target.checked);
                  if (!e.target.checked) setTpStr("");
                }}
                data-testid="tp-toggle"
              />
              <span>Take profit / Stop loss</span>
            </label>
            {tpOn && (
              <div className="two brackets">
                <BracketField testId="tp-pnl" placeholder="TP price" ariaLabel="Take profit price" value={tpStr} onChange={setTpStr} inputTestId="tp" estimate={tpEst} />
                <BracketField testId="sl-pnl" placeholder="SL price" ariaLabel="Stop loss price" value={slStr} onChange={setSlStr} inputTestId="sl" estimate={slEst} />
              </div>
            )}
            {tpBad && <div className="dn note">Take profit must be {long ? "above" : "below"} your entry.</div>}
            {slBad && <div className="dn note">Stop loss must be {long ? "below" : "above"} your entry.</div>}
          </>
        )}
        <button type="button" className="btn btn-fire tk-submit" disabled={!canSubmit} onClick={() => void submit()} data-testid="submit-order">
          {busy ? "Placing..." : dead ? "Challenge is not live" : dailyLocked && !reduceOnly ? "Daily loss locked" : untradable ? "Market closed" : tooBig ? `Too big: max ${usd(maxNotional, 0)} at ${leverage}×` : `${label} ${symbol}`}
        </button>
        {dailyLocked && <div className="mute note" data-testid="ticket-daily-lock">{c.lockOnFlatArmed && !(c.dailyLocked || c.risk.dailyLocked) ? "Closing out. New opens and increases are paused until the position is flat. Closing and reducing orders still work." : "Daily loss lock is on. New opens pause for 24 hours from the lock. Closing and reducing orders still work."}</div>}
        {untradable && m?.tradableReason && <div className="mute note">{closedText(m.tradableReason)}</div>}
        {msg && (
          <div className={`note ${msg.ok ? "up" : "dn"}`} role="status" data-testid="order-msg">
            {msg.text}
          </div>
        )}
        <div className="est">
          <div title={locksFirst ? "At this price the daily loss limit is reached: positions close and new opens pause for 24 hours" : "At this price the total loss limit is reached and the account fails"}>
            <span>{locksFirst ? "Trading locks at ≈" : "Account fails at ≈"}</span>
            <b>{breach ? px(breach, symbol) : "—"}</b>
          </div>
          <div>
            <span>Order value</span>
            <b>{size > 0 ? usd(notional, 2) : "—"}</b>
          </div>
          <div>
            <span>Margin required ≈</span>
            <b>{size > 0 ? usd(margin, 2) : "—"}</b>
          </div>
          {tab === "market" && (
            <div>
              <span>Est. slippage</span>
              <b>{size > 0 ? `${num(slip, 2)}%` : "—"}</b>
            </div>
          )}
          <div>
            <span>
              Fees <small>maker / taker</small>
            </span>
            <b>
              {num(maker * 100, 3)}% / {num(taker * 100, 3)}%
            </b>
          </div>
        </div>
      </div>
    </div>
  );
}

function sizeEquiv(unit: SizeUnit, size: number, entry: number, mark: number, symbol: string): string {
  if (unit === "usd" && !(entry > 0)) return "Waiting for a price";
  if (!(size > 0)) {
    const stepPrice = unit === "usd" ? entry : mark > 0 ? mark : entry;
    const step = sizeStep(stepPrice, symbol);
    const label = formatSizeInput(step, stepDecimals(stepPrice, symbol)) || String(step);
    return `Below the minimum size (${label} ${baseUnitLabel(symbol)})`;
  }
  if (unit === "usd") return `≈ ${num(size, stepDecimals(entry, symbol))} ${baseUnitLabel(symbol)}`;
  return `≈ ${usd(size * usdPerBase(symbol, entry > 0 ? entry : mark), 2)}`;
}

function BracketField({ testId, placeholder, ariaLabel, value, onChange, inputTestId, estimate }: { testId: string; placeholder: string; ariaLabel: string; value: string; onChange: (v: string) => void; inputTestId: string; estimate?: { pnl: number; pct: number } }) {
  return (
    <div className="bracket">
      <label className="inp">
        <input inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ""))} data-testid={inputTestId} aria-label={ariaLabel} />
        <span>$</span>
      </label>
      {estimate && (
        <div className={`bracket-pnl ${estimate.pnl < 0 ? "dn" : "up"}`} data-testid={testId} title="Estimated price PnL if this fills, before fees">
          <span>{formatBracketUsd(estimate.pnl)}</span>
          <span className="pct"> · {formatBracketPct(estimate.pct)}</span>
        </div>
      )}
    </div>
  );
}

const REASONS: Record<string, string> = {
  market_not_whitelisted: "That market is not tradable on Garuda.",
  eval_only_market: "Compute and Pre-IPO markets are evaluation only. Funded accounts stay on Phoenix.",
  min_notional: "That order is below the $10 minimum notional.",
  feed_halted: "Trading in this market is halted: the price feed looks unhealthy.",
  stale_feed: "Market data is stale. Try again in a moment.",
  stale_book: "The order book is too old to fill against. Try again in a moment.",
  book_mark_divergence: "The order book does not match the mark, so the order was not filled. Try again in a moment.",
  no_liquidity: "The book has no liquidity on that side right now.",
  opposite_on_other_account: "Another of your accounts holds the opposite position in this market. Hedging between your own accounts is against the rules.",
  "circuit_breaker:spread": "Paused: the spread is unusually wide.",
  "circuit_breaker:depth": "Paused: the book is too thin right now.",
  funded_not_activated: "Your funded account is being set up",
  funded_paused: "This funded account is paused. You can still close a position.",
  leverage_cap_exceeded: "That would exceed the leverage cap.",
  reduce_only_no_position: "Reduce-only needs an open position to reduce.",
  post_only_would_cross: "Post-only limit would cross the book.",
  invalid_size: "Enter a size above zero.",
};
const reasonText = (r?: string): string => {
  if (!r) return "Order rejected";
  if (r === "take_profit_wrong_side") return "Take-profit must be above the entry for a long, below it for a short.";
  if (r === "stop_loss_wrong_side") return "Stop-loss must be below the entry for a long, above it for a short.";
  if (r === "stop_would_trigger") return "That stop would trigger right away: use a market order.";
  if (r.startsWith("market_closed")) return "This market is closed right now.";
  return REASONS[r] ?? r.replace(/[_:]/g, " ");
};
