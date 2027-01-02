import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, errorText, isTransient } from "../lib/api";
import { fundedTerminalUrl } from "../lib/desk";
import { useTerminalHost } from "../lib/terminalHost";
import { POLL } from "../lib/config";
import { Icon } from "../components/Icon";
import { useMedia, useNow, usePoll } from "../lib/hooks";
import { useSession } from "../lib/session";
import { chartBracket } from "../lib/bracketPnl";
import { bracketRejectMessage, entryAnchor, entryBracketSideOk, parsePendingId, pendingLines, positionBracketPriceOk } from "../lib/dragBracket";
import { EVAL_TARGET_LABEL, evalPassTargetForAccount, evalTargetAccountFromChallenge, evalTargetTitle } from "../lib/evalPassTarget";
import { applyTick, breachPrice, changePct } from "../lib/trade";
import { closedText, dailyCountdownMs, hms, num, priceDecimals, px, pctSigned, usd } from "../lib/format";
import { knightView, tierDisplayName } from "../lib/knight";
import { CANDLE_TF, TF_MS, TF_BARS, readTf, writeTf } from "../lib/timeframes";
import type { Candle, ChallengeState } from "../lib/types";
import { Gate, Notice } from "../components/Gate";
import { HudTiles } from "../components/Hud";
import { DeskStatusBar } from "../components/DeskStatusBar";
import { BattleSlot } from "../components/Battle";
import { TerminalHudBar, TerminalStatsChrome } from "../components/TerminalHudBar";
import { hudSurfaces, readOrderBookCollapsed, readStatsExpanded, writeOrderBookCollapsed, writeStatsExpanded } from "../lib/terminalHud";
import { LevelUpCelebration } from "../components/LevelUp";
import { PriceChart, type ChartGuide, type ChartOrder, type ChartPosition, type PriceMark } from "../components/Chart";
import { protectionOf } from "../components/ProtectPosition";
import { closeNotice, reverseNotice } from "../lib/positionActions";
import { BarLegend, ChartMenu } from "../components/ChartTools";
import { paneCount, setFull, useChartTools } from "../lib/chartTools";
import { ChartLoader } from "../components/ChartLoader";
import { OrderTicket } from "../components/OrderTicket";
import { MarketButton, MarketPicker } from "../components/MarketPicker";
import { MarketFavorites, MarketStats } from "../components/MarketFavorites";
import { BookPanel, type BookView } from "../components/BookPanel";
import { PositionsPanel } from "../components/Positions";
import { PathToFundedPanel } from "../components/PathToFunded";
import { EchoesOverlay } from "../components/EchoesOverlay";
import { formatEchoSpan } from "../lib/echoes";
import { Ascension } from "./Ascension";
import { PageSkeleton } from "../components/Skeleton";


export function Terminal({ desk = false }: { desk?: boolean } = {}) {
  const { id } = useParams();
  const inner = id ? <TerminalView id={id} desk={desk} /> : <Pick desk={desk} />;
  if (desk) return inner;
  return <Gate note="Your wallet opens your challenge accounts. Sign in to trade." loading={<PageSkeleton kind="terminal" />}>{inner}</Gate>;
}

/** /terminal with no id: jump to the latest live challenge, or offer to start one. */
function Pick({ desk = false }: { desk?: boolean }) {
  const list = usePoll(() => api.challenges(), 15_000, "pick", true, "challenges");
  const { wallet } = useSession();
  const nav = useNavigate();
  const home = desk ? "/m/desk" : "/terminal";
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!list.data) return <PageSkeleton kind="terminal" note={list.error ? "This is slow, trying again..." : undefined} />;
  const all = list.data;
  const live = all.filter((c) => c.status === "active" && c.lifecycle === "active").sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const target = live[0] ?? [...all].sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
  if (!desk && target) return <Navigate replace to={`/terminal/${target.id}`} />;

  const demo = async () => {
    setBusy(true);
    setErr(null);
    try {
      const c = await api.createDemo(undefined, wallet ?? undefined);
      nav(`${home}/${c.id}`);
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };
  if (desk) {
    return (
      <main className="pg-terminal is-desk" data-testid="desk-picker">
        <p className="kicker">Desk</p>
        <h1>Accounts</h1>
        <p className="lede">Demo and evaluation accounts trade here. Funded accounts open on garuda.markets.</p>
        <div className="mini-tiers">
          {all.map((c) => {
            const kind = c.demo ? "Demo" : c.stage === "funded" ? "Funded" : tierDisplayName(c.tier);
            return (
            <Link key={c.id} to={`/m/desk/${c.id}`} data-testid="desk-account" data-stage={c.stage}>
              <span>
                <b>{c.knight}</b>
                <small className="mute"> {kind} · {c.status}</small>
              </span>
              <b>{usd(c.account.equity, 0)}</b>
            </Link>
            );
          })}
        </div>
        <div className="actions">
          <button className="btn btn-fire" onClick={() => void demo()} disabled={busy} data-testid="start-demo">
            {busy ? "Starting..." : "Start free demo"}
          </button>
          <Link className="btn btn-ghost" to="/m/start">Start a challenge</Link>
        </div>
        {err && <p className="dn" style={{ fontSize: 13 }}>{err}</p>}
      </main>
    );
  }
  return (
    <Notice title="Nothing to trade yet" note="Try the free $5,000 demo first, or start a challenge to earn a funded account.">
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
        <button className="btn btn-fire" onClick={() => void demo()} disabled={busy} data-testid="start-demo">
          {busy ? "Starting..." : "Start free demo"}
        </button>
        <Link className="btn btn-ghost" to="/challenges">
          See challenges
        </Link>
      </div>
      {err && <p className="dn" style={{ fontSize: 13 }}>{err}</p>}
    </Notice>
  );
}

/** No challenge state after this long: say the data is slow (polling keeps retrying) instead of a bare loader. */
const SLOW_MS = 10_000;

function TerminalView({ id, desk = false }: { id: string; desk?: boolean }) {
  const st = usePoll(() => api.challenge(id), POLL.stateMs, id, true, `challenge:${id}`);
  const c = st.data;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [id]);
  if (st.error instanceof ApiError && !c && !isTransient(st.error)) {
    const gone = st.error.status === 404 || st.error.status === 403;
    return <Notice title={gone ? "Challenge not found" : "Cannot load this challenge"} note={gone ? "It does not exist, or it belongs to another wallet." : st.error.message}>
      <Link className="btn btn-ghost" to="/barracks">Back to accounts</Link>
    </Notice>;
  }
  if (!c) {
    const waiting = slow || (st.error !== undefined && isTransient(st.error));
    return <PageSkeleton kind="terminal" note={waiting ? "Market data is slow, retrying..." : undefined} />;
  }
  if (desk && c.stage === "funded") {
    return (
      <main className="pg-terminal is-desk" data-testid="desk-funded">
        <div className="panel gate dots">
          <p className="kicker">Funded</p>
          <h2 className="pt">{c.knight}</h2>
          <p className="mute">Funded accounts trade on garuda.markets. This desk does not send those orders.</p>
          <a className="btn btn-fire" href={fundedTerminalUrl(c.id)} data-testid="funded-link">Open on garuda.markets</a>
        </div>
      </main>
    );
  }
  if (c.status === "wounded") {
    if (!desk) return <Navigate replace to={`/revive/${c.id}`} />;
    return (
      <main className="pg-terminal is-desk" data-testid="desk-wounded">
        <div className="panel gate dots">
          <h2 className="pt">This account is wounded</h2>
          <p className="mute">Revive it on garuda.markets. The desk does not open a ticket for it.</p>
          <a className="btn btn-fire" href={`https://garuda.markets/revive/${c.id}`}>Open on garuda.markets</a>
        </div>
      </main>
    );
  }
  if (c.status === "passed") return <Ascension c={c} onState={st.set} />;
  return <Battle c={c} onState={st.set} reload={st.reload} desk={desk} />;
}

function Battle({ c, onState, reload, desk = false }: { c: ChallengeState; onState: (s: ChallengeState) => void; reload: () => Promise<void>; desk?: boolean }) {
  const { placeOrder } = useTerminalHost();
  const { rules } = useSession();
  const [query] = useSearchParams();
  // /terminal/:id?market=BTC opens on that market. An unknown one falls back to SOL.
  const [symbol, setSymbol] = useState(() => {
    const asked = query.get("market");
    return asked && rules?.markets.some((x) => x.symbol === asked) ? asked : "SOL";
  });
  // phones: the order ticket is a bottom sheet opened from the Trade bar
  const [sheet, setSheet] = useState(false);
  const [sheetSide, setSheetSide] = useState<"buy" | "sell">("buy");
  const [sheetToken, setSheetToken] = useState(0);
  const openSheet = (side: "buy" | "sell") => {
    setSheetSide(side);
    setSheetToken((n) => n + 1);
    setSheet(true);
  };
  const phone = useMedia("(max-width:820px)");
  const mobile = phone || desk;
  const locked = Boolean(c.dailyLocked || c.risk.dailyLocked);
  const closingOut = Boolean(c.lockOnFlatArmed) && !locked;
  // Only the unlock countdown needs seconds. Without it the whole page redrew once a second for nothing.
  const now = useNow(locked ? 1000 : 60_000);
  const unlockMs = dailyCountdownMs(c, now);
  useEffect(() => {
    if (!locked) return;
    if (unlockMs > 0) return;
    void reload();
  }, [locked, unlockMs, reload]);
  // Side book only. Phones and the Farcaster desk already switch Chart / Order Book / Recent Trades, and that is left alone.
  const [view, setView] = useState<"chart" | BookView>("chart");
  const [bookView, setBookView] = useState<BookView>("book");
  const [picking, setPicking] = useState(false);
  const [tf, setTf] = useState<(typeof CANDLE_TF)[number]>(readTf);
  const [reviving, setReviving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [echoesOpen, setEchoesOpen] = useState(false);
  const [echoBars, setEchoBars] = useState<Candle[]>([]);
  const [echoSpan, setEchoSpan] = useState<string>("");
  const [statsExpanded, setStatsExpanded] = useState(readStatsExpanded);
  const toggleStats = () => {
    setStatsExpanded((on) => {
      const next = !on;
      writeStatsExpanded(next);
      return next;
    });
  };
  const [bookCollapsed, setBookCollapsed] = useState(readOrderBookCollapsed);
  const setBookHidden = (hidden: boolean) => {
    setBookCollapsed(hidden);
    writeOrderBookCollapsed(hidden);
  };
  const hideBook = useCallback(() => setBookHidden(true), []); // eslint-disable-line react-hooks/exhaustive-deps
  const sideBook = !mobile && !bookCollapsed;

  const market = usePoll(() => api.market(symbol, 14), POLL.marketMs, symbol, true, `market:${symbol}`);
  // history grows as the user scrolls back: 200 bars first, then more, up to the API's cap
  const [depth, setDepth] = useState({ key: "", bars: 200, done: false });
  const histKey = `${symbol}:${tf}`;
  const bars = depth.key === histKey ? depth.bars : 200;
  // each answer remembers what it was asked for, so a stale answer is never mistaken for "no more history"
  const candles = usePoll(async () => ({ key: histKey, bars, r: await api.candles(symbol, tf, bars) }), POLL.chartMs, `${histKey}:${bars}`);
  const got = candles.data?.key === histKey ? candles.data : undefined;
  const candleFailed = Boolean(candles.error) && !got;
  const shown = got?.r;
  useEffect(() => {
    if (got && got.bars === bars && depth.key === histKey && got.r.candles.length < bars - 5) setDepth((d) => ({ ...d, done: true }));
  }, [got, bars, depth.key, histKey]);
  const needMore = () => {
    if (!got || got.bars !== bars) return; // the last request is still on its way
    setDepth((d) => {
      const cur = d.key === histKey ? d : { key: histKey, bars: 200, done: false };
      if (cur.done || cur.bars >= 1000) return cur;
      return { key: histKey, bars: Math.min(1000, cur.bars + 300), done: false };
    });
  };
  const m = market.data;
  const live = useMemo(() => (shown && m ? applyTick(shown.candles, TF_MS[tf], m.mark, m.fetchedAt) : (shown?.candles ?? [])), [shown, m, tf]);
  useEffect(() => {
    if (!echoesOpen) return;
    let gone = false;
    void api.echoesCandles(symbol, tf).then((r) => {
      if (gone) return;
      setEchoBars(r.candles);
      setEchoSpan(formatEchoSpan(r.bars ?? r.candles.length, r.earliest ?? r.candles[0]?.time));
    }).catch(() => {
      if (!gone) {
        setEchoBars([]);
        setEchoSpan("");
      }
    });
    return () => {
      gone = true;
    };
  }, [echoesOpen, symbol, tf]);
  const echoesCandles = echoBars.length >= live.length ? echoBars : live;

  const pos = c.positions.find((p) => p.symbol === symbol);
  const chartTools = useChartTools();
  const full = chartTools.full && !desk && (!mobile || view === "chart");
  useEffect(() => () => setFull(false), []);
  useEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[role=dialog]")) setFull(false); };
    document.documentElement.classList.add("chart-full");
    window.addEventListener("keydown", key);
    return () => { document.documentElement.classList.remove("chart-full"); window.removeEventListener("keydown", key); };
  }, [full]);
  const marks = useMemo<PriceMark[]>(() => {
    const out: PriceMark[] = [];
    if (pos) {
      out.push({ price: pos.entryPrice, color: "#eeeef3", title: `${pos.side.toUpperCase()} ${pos.size.toFixed(2)} ${symbol}` });
      out.push({ price: breachPrice(pos, c.risk), color: "#ff5f6d", title: "BREACH" });
    }
    return out;
  }, [pos, c.risk, symbol]);

  // resting orders as draggable tags on the chart (PilotBot style): drag to re-price, x to cancel.
  // A resting entry also carries TP/SL buttons. Prices stored on it draw as pending lines until the entry fills.
  const chartOrders = useMemo<ChartOrder[]>(() => {
    const live = c.openOrders
      .filter((o) => o.symbol === symbol && (o.limitPrice || o.triggerPrice))
      .map((o): ChartOrder => {
        const entry = entryAnchor(o, symbol);
        if (o.type === "stop") {
          const sl = o.reduceOnly;
          const kind = sl ? "sl" : "stop";
          return { id: o.id, price: o.triggerPrice!, kind, label: `${sl ? "SL" : o.side === "buy" ? "Buy stop" : "Sell stop"} ${num(o.remaining, 4)}`, bracket: chartBracket(kind, pos, o.remaining), entry };
        }
        const tp = Boolean(pos && o.reduceOnly && (pos.side === "long" ? o.limitPrice! > pos.markPrice : o.limitPrice! < pos.markPrice));
        const kind = tp ? "tp" : o.side;
        return { id: o.id, price: o.limitPrice!, kind, label: `${tp ? "TP" : o.side === "buy" ? "Buy" : "Sell"} ${num(o.remaining, 4)}`, bracket: chartBracket(kind, pos, o.remaining), entry };
      });
    const pending = pendingLines(c.openOrders, symbol).map((line): ChartOrder => ({
      id: line.id,
      price: line.price,
      kind: line.kind,
      label: `${line.kind === "tp" ? "TP" : "SL"} ${num(line.size, 4)}`,
      bracket: { side: line.side, entry: line.entry, size: line.size },
      pending: true,
    }));
    return [...live, ...pending];
  }, [c.openOrders, pos, symbol]);
  const chartPosition: ChartPosition | undefined = pos && pos.entryPrice > 0 && pos.size > 0
    ? { entry: pos.entryPrice, mark: pos.markPrice, side: pos.side, size: pos.size, pnl: pos.unrealizedPnl }
    : undefined;
  // Closing the whole position on this market at this price reaches the profit target. Not an order.
  const evalGuides = useMemo<ChartGuide[]>(() => {
    const q = evalPassTargetForAccount(evalTargetAccountFromChallenge(c), symbol, m?.mark ?? pos?.markPrice);
    if (!q) return [];
    return [{ id: "eval-target", price: q.price, label: EVAL_TARGET_LABEL, title: evalTargetTitle(c.pathToFunded?.bestDay.maxShare), pnl: q.gap }];
  }, [c, symbol, m?.mark, pos?.markPrice]);
  const [orderErr, setOrderErr] = useState<string | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [positionAction, setPositionAction] = useState<"close" | "reverse" | null>(null);
  const positionLock = useRef(false);
  const showToast = (note: { ok: boolean; text: string }) => {
    setToast(note);
    setOrderErr(note.ok ? null : note.text);
  };
  const bracketServerText = (reason?: string) => {
    if (reason === "take_profit_wrong_side") return "Take profit is on the wrong side of the order price.";
    if (reason === "stop_loss_wrong_side") return "Stop loss is on the wrong side of the order price.";
    if (reason === "stop_would_trigger") return "That stop would trigger immediately.";
    if (reason === "live_routing_bracket_unsupported") return "Take profit and stop loss are not available on live funded routing.";
    if (reason === "live_routing_stop_unsupported") return "Stop orders are not available on live funded routing.";
    if (reason === "bracket_reduce_only") return "A reduce-only order cannot carry a take profit or stop loss.";
    if (reason === "order_not_open") return "That order is no longer open.";
    if (reason === "bracket_no_entry") return "That order has no price to attach a take profit or stop loss to.";
    return `Could not set it: ${(reason ?? "rejected").replace(/[_:]/g, " ")}`;
  };
  const setEntryBracket = async (orderId: string, kind: "tp" | "sl", price: number | null) => {
    setOrderErr(null);
    try {
      const res = await api.setOrderBracket(c.id, orderId, kind === "tp" ? { takeProfit: price } : { stopLoss: price });
      if (!res.accepted) {
        setOrderErr(bracketServerText(res.reason));
        return;
      }
      onState(res.state);
    } catch (e) {
      setOrderErr(errorText(e));
    }
  };
  const placePositionBracket = async (kind: "tp" | "sl", price: number) => {
    if (!pos) return;
    if (!positionBracketPriceOk(pos.side, kind, pos.entryPrice, pos.markPrice, price)) {
      setOrderErr(bracketRejectMessage("position", pos.side, kind));
      return;
    }
    const cur = protectionOf(c, pos);
    const prev = kind === "tp" ? cur.tp : cur.sl;
    const prevPrice = kind === "tp" ? prev?.limitPrice : prev?.triggerPrice;
    if (prevPrice !== undefined && prevPrice === price) return;
    setOrderErr(null);
    const exit = pos.side === "long" ? "sell" : "buy";
    try {
      const res = await placeOrder(c.id, {
        symbol: pos.symbol,
        side: exit,
        size: pos.size,
        type: kind === "tp" ? "limit" : "stop",
        limitPrice: kind === "tp" ? price : undefined,
        triggerPrice: kind === "sl" ? price : undefined,
        reduceOnly: true,
      });
      if (!res.accepted) {
        setOrderErr(bracketServerText(res.reason));
        return;
      }
      if (prev) await api.cancelOrder(c.id, prev.id);
      onState(res.state);
      await reload();
    } catch (e) {
      setOrderErr(errorText(e));
      await reload();
    }
  };
  const closeChartPosition = async () => {
    if (!pos || positionLock.current) return;
    positionLock.current = true;
    setPositionAction("close");
    try {
      const res = await placeOrder(c.id, { symbol: pos.symbol, side: pos.side === "long" ? "sell" : "buy", size: pos.size, type: "market", reduceOnly: true });
      onState(res.state);
      showToast(closeNotice(pos.symbol, res.accepted, res.reason));
      if (res.accepted) await reload();
    } catch (e) {
      showToast({ ok: false, text: errorText(e) });
      await reload();
    } finally {
      positionLock.current = false;
      setPositionAction(null);
    }
  };
  const reverseChartPosition = async () => {
    if (!pos || positionLock.current) return;
    positionLock.current = true;
    setPositionAction("reverse");
    try {
      const res = await api.reversePosition(c.id, pos.symbol, pos.side, crypto.randomUUID());
      onState(res.state);
      showToast(reverseNotice(res));
      await reload();
    } catch (e) {
      showToast({ ok: false, text: errorText(e) });
      await reload();
    } finally {
      positionLock.current = false;
      setPositionAction(null);
    }
  };
  const attachEntryBracket = async (orderId: string, kind: "tp" | "sl", price: number) => {
    const o = c.openOrders.find((x) => x.id === orderId);
    const anchor = o ? entryAnchor(o, symbol) : undefined;
    if (!anchor || !entryBracketSideOk(anchor.side, kind, anchor.entry, price)) {
      setOrderErr(bracketRejectMessage("order", anchor?.side ?? "long", kind));
      return;
    }
    await setEntryBracket(orderId, kind, price);
  };
  const cancelOrder = async (id: string) => {
    const pending = parsePendingId(id);
    if (pending) {
      await setEntryBracket(pending.orderId, pending.kind, null);
      return;
    }
    setOrderErr(null);
    try {
      await api.cancelOrder(c.id, id);
      await reload();
    } catch (e) {
      setOrderErr(errorText(e));
    }
  };
  // re-price = place the same order at the new price, then cancel the old one (so a rejected move keeps the order)
  const moveOrder = async (id: string, price: number) => {
    const pending = parsePendingId(id);
    if (pending) {
      await attachEntryBracket(pending.orderId, pending.kind, price);
      return;
    }
    const o = c.openOrders.find((x) => x.id === id);
    if (!o) return;
    setOrderErr(null);
    try {
      const stop = o.type === "stop";
      const res = await placeOrder(c.id, {
        symbol: o.symbol,
        side: o.side,
        size: o.remaining,
        type: stop ? "stop" : "limit",
        limitPrice: stop ? undefined : price,
        triggerPrice: stop ? price : undefined,
        reduceOnly: o.reduceOnly || undefined,
        takeProfit: o.takeProfit,
        stopLoss: o.stopLoss,
      });
      if (!res.accepted) {
        setOrderErr(`Could not move the order: ${(res.reason ?? "rejected").replace(/[_:]/g, " ")}`);
        return;
      }
      await api.cancelOrder(c.id, id);
      await reload();
    } catch (e) {
      setOrderErr(errorText(e));
    }
  };
  const [preset, setPreset] = useState<{ price: number; n: number } | undefined>(undefined);
  const pickPrice = useCallback((p: number) => {
    // the price as the book shows it (the feed can carry more decimals than the market trades in)
    const shownPx = Number(px(p, symbol).replace(/,/g, ""));
    setPreset((x) => ({ price: shownPx, n: (x?.n ?? 0) + 1 }));
    if (mobile) setSheet(true);
  }, [symbol, mobile]);

  const chg = m && live.length ? changePct(live, m.mark, TF_BARS[tf]) : undefined;
  const k = knightView(c);

  async function wake() {
    setReviving(true);
    setErr(null);
    try {
      onState(await api.reactivate(c.id));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setReviving(false);
    }
  }
  useEffect(() => {
    document.title = `${k.name} · Garuda terminal`;
  }, [k.name]);

  /* On the site it is a cell of the trading grid: under the chart and the book, so the order form keeps the full height. */
  const positions = (
    <div className="btm">
      <PositionsPanel c={c} onState={onState} reload={reload} onNotice={showToast} />
    </div>
  );

  return (
    <main className={`${desk ? "pg-terminal is-desk" : "pg-terminal"}${!desk && !phone && statsExpanded ? " stats-open" : ""}`} data-testid={desk ? "desk" : "terminal"}>
      {c.lifecycle !== "active" && (
        <div className="banner" data-testid="dormant-banner">
          <span>
            {c.lifecycle === "dormant" ? "This funded account went dormant after 90 days without trading." : "This account is archived."}
          </span>
          {c.lifecycle === "dormant" && (
            <button className="btn btn-fire btn-sm" onClick={() => void wake()} disabled={reviving}>
              {reviving ? "Waking..." : "Reactivate"}
            </button>
          )}
          {err && <span className="dn">{err}</span>}
        </div>
      )}
      <LevelUpCelebration c={c} />
      {locked && (
        <div className="banner" data-testid="daily-lock-banner" title="Hitting the 3% daily floor flattens open positions and locks new opens for 24 hours from that moment. Your account stays alive unless you hit the 6% Max Drawdown.">
          <span>
            Daily loss limit hit — trading unlocks in <b className="mono">{hms(unlockMs)}</b>
          </span>
        </div>
      )}
      {closingOut && (
        <div className="banner" data-testid="lock-on-flat-banner">
          <span>Closing out — new opens and increases are paused until the position is flat. Closing and reducing orders still work.</span>
        </div>
      )}
      {desk && <DeskStatusBar c={c} />}
      {!desk && hudSurfaces(statsExpanded, phone).slimBar && <TerminalHudBar c={c} onToggle={toggleStats} showToggle={!phone} />}
      {desk && (
        <div className="t-top">
          <BattleSlot c={c} symbol={symbol} />
        </div>
      )}
      {!desk && hudSurfaces(statsExpanded, phone).expandedHud && (
        <div className="term-stats-open" id="terminal-stats-drawer" data-testid="terminal-stats-drawer">
          <TerminalStatsChrome c={c} onToggle={toggleStats} />
          <div className="t-top">
            <BattleSlot c={c} symbol={symbol} />
            <HudTiles c={c} />
          </div>
        </div>
      )}
      <div className={`t-grid${bookCollapsed && !mobile ? " book-collapsed" : ""}`} data-book={sideBook ? "open" : "closed"}>
        <div className={`panel cc${full ? " full" : ""}`} data-view={view} style={{ ["--panes" as string]: paneCount(chartTools.indicators) }}>
          <div className="cc-strip">
            <div className="ch-h">
              <MarketFavorites symbol={symbol} markets={(rules?.markets ?? []).map((x) => x.symbol)} onPick={setSymbol} />
              <MarketButton symbol={symbol} maxLeverage={m?.maxLeverage ?? rules?.markets.find((x) => x.symbol === symbol)?.maxLeverage} onOpen={() => setPicking(true)} />
              {picking && <MarketPicker markets={rules?.markets ?? []} current={symbol} onPick={setSymbol} onClose={() => setPicking(false)} />}
              <div className="px">
                <b data-testid="mark">{m ? px(m.mark, symbol) : "..."}</b>
                {chg !== undefined && <span className={`${chg >= 0 ? "up" : "dn"} mono`} style={{ fontSize: 12 }} title="Change over the bars on the chart">{pctSigned(chg, 2)}</span>}
              </div>
              <MarketStats m={m} />
              <div className="ch-ic">
                <button type="button" className={echoesOpen ? "on" : ""} aria-pressed={echoesOpen} aria-label="Echoes" title="Echoes: find similar moments in the past" data-testid="echoes-toggle" onClick={() => setEchoesOpen((v) => !v)}><Icon name="echoes" /></button>
                {!mobile && <button type="button" className={bookCollapsed ? "" : "on"} aria-pressed={!bookCollapsed} aria-label="Order book" title={bookCollapsed ? "Show the order book" : "Hide the order book"} data-testid={bookCollapsed ? "book-expand" : "book-toggle"} onClick={() => setBookHidden(!bookCollapsed)}><Icon name="book" /></button>}
              </div>
            </div>
          </div>
          <div className="cc-body">
            {mobile && (
              <div className="tabs2 cc-tabs">
                {([["chart", "Chart"], ["book", "Order Book"], ["trades", "Recent Trades"]] as const).map(([v, label]) => (
                  <button key={v} className={view === v ? "on" : ""} onClick={() => { setView(v); if (v !== "chart") setBookView(v); }}>{label}</button>
                ))}
              </div>
            )}
            {mobile && view !== "chart" ? (
              <BookPanel m={m} symbol={symbol} view={bookView} onView={setBookView} onPrice={pickPrice} />
            ) : (
              <>
                <div className="ch-bar">
                  <div className="tf">
                    {CANDLE_TF.map((t) => <button key={t} className={`chip ${t === tf ? "on" : ""}`} onClick={() => { setTf(t); writeTf(t); }}>{t}</button>)}
                  </div>
                  <ChartMenu canFill={!desk} />
                  <BarLegend bars={live} fmt={(n) => px(n, symbol)} />
                </div>
                {toast && <div className={`chart-toast${toast.ok ? " ok" : ""}`} role="status" data-testid="chart-toast">{toast.text}</div>}
                {orderErr && !toast && <div className="chart-err" role="alert">{orderErr}</div>}
                <div className="chart">
                  {candleFailed && <div className="chart-empty" role="alert" data-testid="chart-error">Candles did not load.</div>}
                  {got && live.length === 0 && !candleFailed && <div className="chart-empty" data-testid="chart-empty">No candles for this market.</div>}
                  {!got && !candleFailed && <ChartLoader loading />}
                  <PriceChart candles={live} marks={marks} resetKey={histKey} height={desk ? 280 : undefined} onNeedMore={needMore} orders={chartOrders} guides={evalGuides} position={chartPosition} positionAction={positionAction} onClosePosition={c.status === "active" && c.lifecycle === "active" ? () => void closeChartPosition() : undefined} onReversePosition={c.status === "active" && c.lifecycle === "active" ? () => void reverseChartPosition() : undefined} onCancelOrder={(id) => void cancelOrder(id)} onMoveOrder={(id, p) => void moveOrder(id, p)} onPlacePositionBracket={(kind, price) => void placePositionBracket(kind, price)} onSetEntryBracket={(orderId, kind, price) => void attachEntryBracket(orderId, kind, price)} onBracketReject={setOrderErr} fmt={(n) => px(n, symbol)} precision={priceDecimals(symbol)} fontFamily={desk ? "\"Geist Pixel Circle\", ui-monospace, monospace" : undefined} fontSize={desk ? 12 : undefined} symbol={symbol} mark={m?.mark} change={chg} barMs={TF_MS[tf]} />
                </div>
              </>
            )}
          </div>
          {m && !m.tradable && <div className="banner" style={{ margin: 12 }}>{closedText(m.tradableReason)}</div>}
          {echoesOpen && <EchoesOverlay candles={echoesCandles} symbol={symbol} timeframe={tf} historySpan={echoSpan} onClose={() => setEchoesOpen(false)} />}
        </div>
        {sideBook && <BookPanel m={m} symbol={symbol} view={bookView} onView={setBookView} onPrice={pickPrice} onHide={hideBook} />}
        <div className={`tk-wrap${sheet ? " open" : ""}`}>
          <div className="tk-backdrop" onClick={() => setSheet(false)} />
          <div className="tk-sheet">
            <div className="tk-sheet-hd">
              <b>Trade {symbol}</b>
              <button type="button" aria-label="Close" onClick={() => setSheet(false)}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></button>
            </div>
            <OrderTicket c={c} m={m} symbol={symbol} rules={rules} preset={preset} sidePreset={desk ? sheetSide : undefined} sideToken={desk ? sheetToken : undefined} onState={(s) => { onState(s); setSheet(false); }} />
          </div>
        </div>
        {!desk && positions}
      </div>
      <div className="t-tradebar">
        {desk ? (
          <>
            <button type="button" className="btn desk-long" onClick={() => openSheet("buy")} data-testid="desk-long">Long {symbol}</button>
            <button type="button" className="btn desk-short" onClick={() => openSheet("sell")} data-testid="desk-short">Short {symbol}</button>
          </>
        ) : (
          <button type="button" className="btn btn-fire" onClick={() => setSheet(true)} data-testid="mobile-trade">Trade {symbol}</button>
        )}
      </div>
      {desk && positions}
      {/* Desktop keeps the meter cards. The desk opens the same numbers from the strip. */}
      {!desk && <PathToFundedPanel c={c} />}
    </main>
  );
}
