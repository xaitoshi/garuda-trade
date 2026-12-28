import { memo } from "react";
import { api } from "../lib/api";
import { POLL } from "../lib/config";
import { usePoll } from "../lib/hooks";
import { priceDecimals, px } from "../lib/format";
import type { MarketView } from "../lib/types";

export type BookView = "book" | "trades";
const ROWS = 9;
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const qty = (n: number) => (n >= 1000 ? whole.format(n) : n >= 10 ? n.toFixed(2) : n.toFixed(3));
const clock = (ms: number) => time.format(ms);

/**
 * PilotBot's book panel: the order book (asks above the spread, bids below, cumulative depth bars) and the recent
 * trades tape.
 */
/** Memoised: the page around it redraws every second, the book only changes with the market. */
export const BookPanel = memo(function BookPanel({ m, symbol, view, onView, onPrice, onHide }: { m: MarketView | undefined; symbol: string; view: BookView; onView: (v: BookView) => void; onPrice?: (p: number) => void; onHide?: () => void }) {
  const tape = usePoll(() => api.trades(symbol, 40), POLL.marketMs, symbol, view === "trades");
  const asks = (m?.book.asks ?? []).slice(0, ROWS);
  const bids = (m?.book.bids ?? []).slice(0, ROWS);
  const cum = (xs: [number, number][]) => { let t = 0; return xs.map(([p, q]) => [p, q, (t += q)] as const); };
  const a = cum(asks), b = cum(bids);
  const max = Math.max(a[a.length - 1]?.[2] ?? 0, b[b.length - 1]?.[2] ?? 0) || 1;
  const spread = m?.bestAsk !== undefined && m?.bestBid !== undefined ? m.bestAsk - m.bestBid : undefined;
  const row = (side: "ask" | "bid") => ([p, q, t]: readonly [number, number, number]) => (
    <div key={`${side}${p}`} className={`bk-row ${side}${onPrice ? " pick" : ""}`} style={{ ["--d" as string]: `${(t / max) * 100}%` }} onClick={onPrice ? () => onPrice(p) : undefined} title={onPrice ? "Use this price for a limit order" : undefined}>
      <span>{px(p, symbol)}</span><span>{qty(q)}</span><span>{qty(t)}</span>
    </div>
  );
  return (
    <div className="panel bookp" data-testid="book-panel">
      <div className="tabs2 bk-tabs">
        <button className={view === "book" ? "on" : ""} onClick={() => onView("book")}>Order Book</button>
        <button className={view === "trades" ? "on" : ""} onClick={() => onView("trades")}>Recent Trades</button>
        {onHide && (
          <button type="button" className="bk-hide" title="Collapse order book" aria-label="Collapse order book" data-testid="book-collapse" onClick={onHide}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10.2 3.5 5.8 8l4.4 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
      {view === "book" ? (
        <div className="bk">
          <div className="bk-hd"><span>Price</span><span>Size</span><span>Total</span></div>
          <div className="bk-side asks">{[...a].reverse().map(row("ask"))}</div>
          <div className="bk-mid">
            <b>{m ? px(m.mid, symbol) : "—"}</b>
            <span>Spread {spread !== undefined ? `${spread < 1 ? spread.toFixed(Math.max(4, priceDecimals(symbol) ?? 0)) : px(spread, symbol)} · ${((spread / m!.mid) * 100).toFixed(3)}%` : "—"}</span>
          </div>
          <div className="bk-side bids">{b.map(row("bid"))}</div>
        </div>
      ) : (
        <div className="bk">
          <div className="bk-hd"><span>Price</span><span>Size</span><span>Time</span></div>
          <div className="bk-tape">
            {(tape.data?.trades ?? []).map((t, i) => (
              <div key={`${t.time}-${i}`} className={`bk-tr ${t.side}`}><span>{px(t.price, symbol)}</span><span>{qty(t.size)}</span><span>{clock(t.time)}</span></div>
            ))}
            {tape.data && !tape.data.trades.length && <div className="bk-empty">No recent trades</div>}
            {!tape.data && <div className="bk-empty">Loading trades...</div>}
          </div>
          {tape.data?.source === "synthetic" && <div className="bk-src">synthetic tape · offline replay</div>}
        </div>
      )}
    </div>
  );
});
