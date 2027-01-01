import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { castClose } from "../lib/desk";
import { useTerminalHost } from "../lib/terminalHost";
import type { ChallengeState, Order } from "../lib/types";
import { Activity } from "./Activity";
import { TokenIcon } from "./MarketPicker";
import { ClosePosition } from "./ClosePosition";
import { ProtectPosition, protectionOf } from "./ProtectPosition";
import { useSession } from "../lib/session";
import { clock, num, pctSigned, px, usd, usdSigned } from "../lib/format";
import { canShareToSocial, socialAttachHref } from "../lib/social";
import { reverseNotice } from "../lib/positionActions";

type Tab = "positions" | "orders" | "history" | "activity" | "balances";

export function PositionsPanel({ c, onState, reload, onNotice }: { c: ChallengeState; onState: (s: ChallengeState) => void; reload: () => Promise<void>; onNotice?: (note: { ok: boolean; text: string }) => void }) {
  // ?tab=history opens that tab and brings the panel into view.
  const asked = useSearchParams()[0].get("tab");
  const [tab, setTab] = useState<Tab>(asked === "history" || asked === "activity" ? asked : "positions");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked) panel.current?.scrollIntoView({ block: "center" });
  }, [asked]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const live = c.status === "active" && c.lifecycle === "active";
  const { rules } = useSession();
  const desk = useTerminalHost().desk;
  const [closing, setClosing] = useState<{ symbol: string; type: "market" | "limit" } | null>(null);
  const closingPos = closing ? c.positions.find((x) => x.symbol === closing.symbol) : undefined;
  const [protecting, setProtecting] = useState<string | null>(null);
  const [reversing, setReversing] = useState<string | null>(null);

  async function reverse(symbol: string, side: "long" | "short") {
    if (reversing) return;
    setReversing(symbol);
    setErr(null);
    try {
      const res = await api.reversePosition(c.id, symbol, side, crypto.randomUUID());
      onState(res.state);
      const note = reverseNotice(res);
      if (!note.ok) setErr(note.text);
      onNotice?.(note);
      await reload();
    } catch (e) {
      const text = errorText(e);
      setErr(text);
      onNotice?.({ ok: false, text });
    } finally {
      setReversing(null);
    }
  }
  const protectPos = protecting ? c.positions.find((x) => x.symbol === protecting) : undefined;

  async function cancel(o: Order) {
    setBusy(o.id);
    setErr(null);
    try {
      await api.cancelOrder(c.id, o.id);
      await reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const tag = (o: Order): string => {
    const p = c.positions.find((x) => x.symbol === o.symbol);
    if (o.type === "stop") return o.reduceOnly ? "SL" : "STOP";
    if (o.reduceOnly && p && o.limitPrice) {
      const closes = (p.side === "long") === (o.side === "sell");
      if (closes) return (p.side === "long" ? o.limitPrice > p.markPrice : o.limitPrice < p.markPrice) ? "TP" : "SL";
    }
    return o.reduceOnly ? "RO" : "LMT";
  };

  return (
    <div className="panel" data-testid="positions-panel" ref={panel}>
      {closing && closingPos && (
        <ClosePosition
          key={closing.symbol + closing.type}
          c={c}
          p={closingPos}
          initial={closing.type}
          fees={{ maker: rules?.fees.makerFeeRate ?? 0.00005, taker: rules?.fees.takerFeeRate ?? 0.00035 }}
          onClose={() => setClosing(null)}
          onDone={(st) => (st ? onState(st) : void reload())}
        />
      )}
      {protectPos && <ProtectPosition key={protectPos.symbol} c={c} p={protectPos} onClose={() => setProtecting(null)} onDone={reload} />}
      <div className="tb">
        <button className={tab === "positions" ? "on" : ""} onClick={() => setTab("positions")}>
          Positions<em>{c.positions.length}</em>
        </button>
        <button className={tab === "orders" ? "on" : ""} onClick={() => setTab("orders")}>
          Open orders<em>{c.openOrders.length}</em>
        </button>
        <button className={tab === "history" ? "on" : ""} onClick={() => setTab("history")}>
          History
        </button>
        <button className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")} data-testid="tab-activity">
          Activity
        </button>
        <button className={tab === "balances" ? "on" : ""} onClick={() => setTab("balances")}>
          Balances
        </button>
      </div>
      {err && <div className="dn note" style={{ padding: "8px 18px" }}>{err}</div>}
      <div className="tbl-scroll">
        {tab === "positions" && (
          <table className="pos-tbl">
            <thead>
              <tr>
                <th>Market</th>
                <th>Side</th>
                <th>Size</th>
                <th>Entry</th>
                <th>Mark</th>
                <th>Breach</th>
                <th>uPnL</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {c.positions.length === 0 && (
                <tr>
                  <td colSpan={8} className="mute">No open positions.</td>
                </tr>
              )}
              {c.positions.map((p) => {
                const breach = Math.max(0, p.markPrice - (p.side === "long" ? 1 : -1) * (c.risk.bufferRemaining / p.size));
                return (
                  <tr key={p.symbol} className="pos-row">
                    <td className="c-mkt">
                      <span className="pos-mkt"><TokenIcon symbol={p.symbol} size={22} /><b>{p.symbol}-PERP</b>{p.leverageCap && <span className="tag">{p.leverageCap}x cap</span>}</span>
                    </td>
                    <td data-label="Side" className={p.side === "long" ? "up" : "dn"}>{p.side === "long" ? "Long" : "Short"}</td>
                    <td data-label="Size">{num(p.size, 4)}</td>
                    <td data-label="Entry">{px(p.entryPrice, p.symbol)}</td>
                    <td data-label="Mark">{px(p.markPrice, p.symbol)}</td>
                    <td data-label="Breach">{px(breach, p.symbol)}</td>
                    <td data-label="uPnL" className={p.unrealizedPnl >= 0 ? "up" : "dn"}>
                      <b>{usdSigned(p.unrealizedPnl, 2)}</b>
                      {p.entryPrice * p.size > 0 && <small className="upnl-pct">{pctSigned(p.unrealizedPnl / (p.entryPrice * p.size), 2)}</small>}
                    </td>
                    <td className="c-acts" style={{ textAlign: "right" }}>
                      <span className="pos-acts">
                        {(() => {
                          const pr = protectionOf(c, p);
                          return (
                            <button className={`chip prot-chip${pr.tp || pr.sl ? " set" : ""}`} disabled={!live} onClick={() => setProtecting(p.symbol)} data-testid={`tpsl-${p.symbol}`} title="Take profit / stop loss">
                              {pr.tp || pr.sl ? <>{pr.tp ? <span className="up">{px(pr.tp.limitPrice!, p.symbol)}</span> : "–"} / {pr.sl ? <span className="dn">{px(pr.sl.triggerPrice!, p.symbol)}</span> : "–"}</> : "TP/SL"}
                            </button>
                          );
                        })()}
                        <button className="chip" disabled={!live} onClick={() => setClosing({ symbol: p.symbol, type: "limit" })} data-testid={`limit-close-${p.symbol}`}>Limit</button>
                        <button className="chip" disabled={!live} onClick={() => setClosing({ symbol: p.symbol, type: "market" })} data-testid={`close-${p.symbol}`}>Market</button>
                        <button className="chip" disabled={!live || reversing !== null} onClick={() => void reverse(p.symbol, p.side)} data-testid={`reverse-${p.symbol}`} title="Reverse position">{reversing === p.symbol ? "…" : "Reverse"}</button>
                      </span>
                    </td>
                  </tr>
                );
              })}
              {c.openOrders.map((o) => (
                <tr className="sub" key={o.id}>
                  <td className="c-mkt">
                    <span className="pos-mkt"><TokenIcon symbol={o.symbol} size={20} />{o.symbol}-PERP <span className="tag">{tag(o)}</span></span>
                  </td>
                  <td data-label="Side">{o.side === "buy" ? "Buy" : "Sell"}</td>
                  <td data-label="Size">{num(o.remaining, 4)}</td>
                  <td data-label={o.type === "stop" ? "Trigger" : "Price"}>{o.limitPrice ? px(o.limitPrice, o.symbol) : o.triggerPrice ? `at ${px(o.triggerPrice, o.symbol)}` : "-"}</td>
                  <td colSpan={3} className="c-type">{o.reduceOnly ? "Reduce-only" : o.type === "stop" ? "Stop" : "Limit"}</td>
                  <td className="c-cancel" style={{ textAlign: "right" }}>
                    <button className="linkbtn" disabled={busy === o.id} onClick={() => void cancel(o)}>
                      Cancel
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "orders" && (
          <table className="ord-tbl">
            <thead>
              <tr>
                <th>Market</th>
                <th>Side</th>
                <th>Type</th>
                <th>Size</th>
                <th>Price</th>
                <th>Flags</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {c.openOrders.length === 0 && (
                <tr>
                  <td colSpan={7} className="mute">No resting orders.</td>
                </tr>
              )}
              {c.openOrders.map((o) => (
                <tr key={o.id}>
                  <td><span className="pos-mkt"><TokenIcon symbol={o.symbol} size={20} />{o.symbol}-PERP</span></td>
                  <td>{o.side === "buy" ? "Buy" : "Sell"}</td>
                  <td>{o.type}</td>
                  <td>{num(o.remaining, 4)}</td>
                  <td>{o.limitPrice ? px(o.limitPrice, o.symbol) : "market"}</td>
                  <td>
                    <span className="tag">{tag(o)}</span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button className="linkbtn" disabled={busy === o.id} onClick={() => void cancel(o)}>
                      Cancel
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "history" && (
          <table className="his-tbl">
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>Market</th>
                <th>Side</th>
                <th>Size</th>
                <th>Price</th>
                <th>Fee</th>
                <th className={desk ? undefined : "pos-realised"}>Realised</th>
                {desk ? <th></th> : <th className="pos-social-col" aria-label="Share to Social"></th>}
              </tr>
            </thead>
            <tbody>
              {c.recentFills.length === 0 && (
                <tr>
                  <td colSpan={8} className="mute">No fills yet.</td>
                </tr>
              )}
              {[...c.recentFills].reverse().map((f) => (
                <tr key={f.id}>
                  <td className="mono">{clock(f.ts)}</td>
                  <td><span className="pos-mkt"><TokenIcon symbol={f.symbol} size={20} />{f.symbol}-PERP {f.forced && <span className="tag dn">Forced</span>}</span></td>
                  <td className={f.side === "buy" ? "up" : "dn"}>{f.side === "buy" ? "Buy" : "Sell"}</td>
                  <td>{num(f.size, 4)}</td>
                  <td>{px(f.price, f.symbol)}</td>
                  <td>{usd(f.fee, 2)}</td>
                  <td className={`${f.realizedPnl >= 0 ? "up" : "dn"}${desk ? "" : " pos-realised"}`}>
                    {f.realizedPnl === 0 ? "-" : usdSigned(f.realizedPnl, 2)}
                  </td>
                  {!desk && (
                    <td className="pos-social-col">
                      {canShareToSocial(c, f) && (
                        <Link className="pos-social-share" to={socialAttachHref(c.id, f.id)} title="Share to Social" aria-label="Share to Social" data-testid="share-to-social">
                          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 2v8M4.5 5.5L8 2l3.5 3.5M3 9v4h10V9" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        </Link>
                      )}
                    </td>
                  )}
                  {desk && (
                    <td>
                      {c.listing?.listed && (f.closedSize ?? 0) > 0 && (
                        <span className="pos-cast">
                          <Link to={`/m/trade/${f.id}`}>Card</Link>
                          <button type="button" data-testid="cast-close" onClick={() => void castClose(f.id)}>Cast</button>
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "activity" && <Activity c={c} />}
        {tab === "balances" && (
          <table className="bal-tbl">
            <tbody>
              {(
                [
                  ["Starting balance", usd(c.account.startingBalance, 2)],
                  ["Balance", usd(c.account.balance, 2)],
                  ["Equity", usd(c.account.equity, 2)],
                  ["Closed profit", usdSigned(c.account.realizedPnl, 2)],
                  ["Open profit", usdSigned(c.account.unrealizedPnl, 2)],
                  ["Fees paid", usd(c.account.feesPaid, 2)],
                  ["Funding paid", usd(c.account.fundingPaid, 2)],
                  ["Margin in use", usd(c.account.requiredMargin, 2)],
                  ["Position size", usd(c.account.grossNotional, 2)],
                ] as const
              ).map(([k, v]) => (
                <tr key={k}>
                  <td className="mute">{k}</td>
                  <td style={{ textAlign: "right" }}>
                    <b>{v}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
