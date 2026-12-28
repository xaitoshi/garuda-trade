import { useEffect, useRef, useState } from "react";
import { CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, createChart, type IChartApi, type IPriceLine, type ISeriesApi, type MouseEventParams, type Time, type UTCTimestamp } from "lightweight-charts";
import { formatBracketUsd, tagPnl, type BracketSide, type ChartBracket } from "../lib/bracketPnl";
import { useChartTheme, type ChartTheme } from "../lib/chartTheme";
import { asciiHeaderParts, formatAsciiHover, paintAscii, paintDotted, sizeCanvas, THEME_BG } from "../lib/chartThemePaint";
import { bracketDragPreview, bracketRejectMessage, entryBracketSideOk, positionBracketPriceOk, type BracketKind } from "../lib/dragBracket";
import { evalTargetPlacement } from "../lib/evalPassTarget";
import type { Candle } from "../lib/types";
import { sma } from "../lib/trade";

const POSITION_TAG = "chart-pos";
const PREVIEW_TAG = "drag-preview";
/** A finger moving up or down scrolls the page, sideways it moves the chart. Otherwise a phone gets stuck on the chart. */
const CHART_SCROLL = { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false };


export interface PriceMark {
  price: number;
  color: string;
  title: string;
  dashed?: boolean;
}

/** A resting order drawn on the chart as a tag that can be dragged to a new price or cancelled. */
export interface ChartOrder {
  id: string;
  price: number;
  label: string;
  kind: "buy" | "sell" | "tp" | "sl" | "stop";
  /** Set on a TP or SL tag so the label can show the estimated PnL, including while the tag is dragged. */
  bracket?: ChartBracket;
  /** Resting entry. The TP and SL buttons drag a bracket onto this order, stored until it fills. */
  entry?: { orderId: string; entry: number; side: BracketSide; size: number };
  /** Stored on a resting entry. Drawn now, and placed as a working order when that entry fills. */
  pending?: boolean;
}

/** The open position line. TP and SL drag off this chip. The entry price line itself stays a chart price line. */
export interface ChartPosition {
  entry: number;
  mark: number;
  side: BracketSide;
  size: number;
  /** Unrealized PnL, shown as Net PnL. */
  pnl: number;
}

/**
 * A horizontal level that is not an order. No grip, no cancel, and it does not drag.
 * The evaluation profit target uses this so it cannot be mistaken for a TP or SL tag.
 */
export interface ChartGuide {
  id: string;
  price: number;
  label: string;
  /** Tooltip and accessible name. */
  title: string;
  /** Fee-free dollars at this price, shown in the same green chip as a profitable TP tag. */
  pnl?: number;
}

const GREEN = "#3ce362";
const RED = "#ff4953";
const t = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;

/**
 * `onNeedMore` is called when the user scrolls close to the oldest bar; when the parent then supplies a longer history
 * (older bars prepended) the view stays where it was instead of jumping.
 */
export function PriceChart({ candles, marks, resetKey, height = 440, onNeedMore, orders = [], guides = [], position, onCancelOrder, onMoveOrder, onPlacePositionBracket, onClosePosition, onReversePosition, positionAction = null, onSetEntryBracket, onBracketReject, fmt = (p: number) => p.toFixed(2), precision, fontFamily = "Inter, system-ui, sans-serif", fontSize = 11, symbol, mark, change }: {
  candles: Candle[];
  marks: PriceMark[];
  resetKey: string;
  height?: number;
  onNeedMore?: () => void;
  orders?: ChartOrder[];
  /** Non-interactive levels (the evaluation profit target). Drawn under the order tags. */
  guides?: ChartGuide[];
  /** Open position on this symbol. Hosts the TP and SL drag handles. */
  position?: ChartPosition;
  onCancelOrder?: (id: string) => void;
  onMoveOrder?: (id: string, price: number) => void;
  /** Release of a drag that started on the position line. The parent places the working order. */
  onPlacePositionBracket?: (kind: BracketKind, price: number) => void;
  /** One-click market close of the charted position. */
  onClosePosition?: () => void;
  /** One-click flip of the charted position to the opposite side. */
  onReversePosition?: () => void;
  /** Which chart action is in flight. Both buttons disable while either one runs. */
  positionAction?: "close" | "reverse" | null;
  /** Release of a drag that started on a resting entry's TP or SL button. */
  onSetEntryBracket?: (orderId: string, kind: BracketKind, price: number) => void;
  /** A release that was on the wrong side, or otherwise not placed. */
  onBracketReject?: (message: string) => void;
  fmt?: (p: number) => string;
  /** Fixed price decimals for the axis and crosshair (the FX pairs). Other markets keep the library default. */
  precision?: number;
  /** Desk passes the pixel face. The main terminal keeps Inter. */
  fontFamily?: string;
  fontSize?: number;
  /** ASCII header: live market, mark, and signed change. */
  symbol?: string;
  mark?: number;
  change?: number;
}) {
  const theme = useChartTheme();
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLCanvasElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const cs = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const vol = useRef<ISeriesApi<"Histogram"> | null>(null);
  const ma = useRef<ISeriesApi<"Line"> | null>(null);
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const themeRef = useRef(theme);
  const drawn = useRef<{ candles: Candle[]; resetKey: unknown; chartEpoch: number } | null>(null);
  themeRef.current = theme;
  const markRef = useRef(mark);
  markRef.current = mark;
  const fmtRef = useRef(fmt);
  fmtRef.current = fmt;
  const hoverRef = useRef<{ time: number; price: number; x: number; y: number } | null>(null);
  const [asciiHover, setAsciiHover] = useState<{ time: number; price: number; x: number; y: number } | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const fitted = useRef<string>("");
  const first = useRef<number | null>(null);
  const more = useRef(onNeedMore);
  more.current = onNeedMore;
  // order tags: positioned every frame from the series' price scale, so they follow scrolling and zooming
  const tags = useRef(new Map<string, HTMLDivElement>());
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const guidesRef = useRef(guides);
  guidesRef.current = guides;
  const ordersBox = useRef<HTMLDivElement>(null);
  const positionRef = useRef(position);
  positionRef.current = position;
  type MoveDrag = { kind: "move"; id: string; pointer: number; startY: number; price: number; moved: boolean };
  type ArmDrag = { kind: "arm"; pointer: number; startY: number; price: number; moved: boolean; bracket: BracketKind; where: "position" | "order"; orderId?: string; entry: number; side: BracketSide; size: number };
  const drag = useRef<MoveDrag | ArmDrag | null>(null);
  const [dragging, setDragging] = useState<{ id: string; price: number } | null>(null);
  const [arming, setArming] = useState<ArmDrag | null>(null);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const s = cs.current;
      if (s) {
        const place = (id: string, price: number) => {
          const el = tags.current.get(id);
          if (!el) return;
          const y = s.priceToCoordinate(price);
          el.style.visibility = y === null ? "hidden" : "visible";
          if (y !== null) el.style.transform = `translateY(${Math.round(y)}px)`;
        };
        // The profit target does not stretch the scale. Off the plot, the chip pins to that edge.
        const placeGuide = (id: string, price: number) => {
          const el = tags.current.get(id);
          if (!el) return;
          const y = s.priceToCoordinate(price);
          const pane = ordersBox.current?.clientHeight ?? 0;
          const placement = y === null ? undefined : evalTargetPlacement(y, pane);
          if (y === null || !placement) {
            el.style.visibility = "hidden";
            delete el.dataset.placement;
            return;
          }
          el.style.visibility = "visible";
          if (placement === "line") {
            delete el.dataset.placement;
            el.style.transform = `translateY(${Math.round(y)}px)`;
            return;
          }
          el.dataset.placement = placement;
          el.style.transform = "none";
        };
        const moving = drag.current?.kind === "move" ? drag.current : null;
        for (const o of ordersRef.current) place(o.id, moving?.id === o.id ? moving.price : o.price);
        for (const g of guidesRef.current) placeGuide(g.id, g.price);
        const pos = positionRef.current;
        if (pos) place(POSITION_TAG, pos.entry);
        const arm = drag.current?.kind === "arm" ? drag.current : null;
        if (arm?.moved) place(PREVIEW_TAG, arm.price);
      }
      try {
        paintThemeLayer();
      } catch {
        /* overlay tags still follow the price scale if a theme frame fails */
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const paintThemeLayer = () => {
    const mode = themeRef.current;
    const canvas = layer.current;
    const c = chart.current;
    const series = cs.current;
    const volume = vol.current;
    if (!canvas || !c || !series || !volume) return;
    if (mode === "default") {
      canvas.style.visibility = "hidden";
      return;
    }
    const pane = c.paneSize();
    const ctx = sizeCanvas(canvas, pane.width, pane.height, window.devicePixelRatio || 1);
    if (!ctx) return;
    canvas.style.visibility = "visible";
    const input = {
      ctx,
      paneW: pane.width,
      paneH: pane.height,
      candles: candlesRef.current,
      xOf: (timeMs: number) => {
        const x = c.timeScale().timeToCoordinate(t(timeMs));
        return x === null ? null : Number(x);
      },
      yOf: (price: number) => {
        const y = series.priceToCoordinate(price);
        return y === null ? null : Number(y);
      },
      volYOf: (v: number) => {
        const y = volume.priceToCoordinate(v);
        return y === null ? null : Number(y);
      },
      livePrice: markRef.current ?? candlesRef.current[candlesRef.current.length - 1]?.close ?? null,
    };
    if (mode === "dotted") paintDotted(input);
    else paintAscii(input);
  };
  const pointerPrice = (clientY: number) => {
    const r = host.current?.getBoundingClientRect();
    const s = cs.current;
    if (!r || !s) return null;
    const p = s.coordinateToPrice(clientY - r.top);
    return p === null ? null : Number(Number(p).toPrecision(6));
  };
  const lockChart = () => chart.current?.applyOptions({ handleScroll: false, handleScale: false });
  const unlockChart = () => chart.current?.applyOptions({ handleScroll: CHART_SCROLL, handleScale: { mouseWheel: true } });
  const startDrag = (e: React.PointerEvent, o: ChartOrder) => {
    if (!onMoveOrder || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind: "move", id: o.id, pointer: e.pointerId, startY: e.clientY, price: o.price, moved: false };
    lockChart();
  };
  const startArm = (e: React.PointerEvent, spec: Omit<ArmDrag, "kind" | "pointer" | "startY" | "price" | "moved">) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind: "arm", pointer: e.pointerId, startY: e.clientY, price: pointerPrice(e.clientY) ?? spec.entry, moved: false, ...spec };
    lockChart();
  };
  const moveDrag = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (!d.moved && Math.abs(e.clientY - d.startY) < 3) return;
    const p = pointerPrice(e.clientY);
    if (p === null || !(p > 0)) return;
    d.moved = true;
    d.price = p;
    if (d.kind === "move") setDragging({ id: d.id, price: p });
    else setArming({ ...d });
  };
  const endDrag = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    unlockChart();
    setDragging(null);
    setArming(null);
    if (d.kind === "arm") {
      if (!d.moved || !(d.price > 0)) return;
      const pos = positionRef.current;
      const side = d.where === "position" && pos ? pos.side : d.side;
      const ok = d.where === "position"
        ? Boolean(pos && positionBracketPriceOk(pos.side, d.bracket, pos.entry, pos.mark, d.price))
        : entryBracketSideOk(d.side, d.bracket, d.entry, d.price);
      if (!ok) {
        onBracketReject?.(bracketRejectMessage(d.where, side, d.bracket));
        return;
      }
      if (d.where === "position") onPlacePositionBracket?.(d.bracket, d.price);
      else if (d.orderId) onSetEntryBracket?.(d.orderId, d.bracket, d.price);
      return;
    }
    const o = ordersRef.current.find((x) => x.id === d.id);
    if (d.moved && o && d.price !== o.price) onMoveOrder?.(d.id, d.price);
  };
  const armPreview = arming ? bracketDragPreview(arming.side, arming.bracket, arming.entry, arming.price, arming.size) : undefined;
  const armValid = arming
    ? arming.where === "position"
      ? Boolean(position && positionBracketPriceOk(position.side, arming.bracket, position.entry, position.mark, arming.price))
      : entryBracketSideOk(arming.side, arming.bracket, arming.entry, arming.price)
    : false;

  const [chartEpoch, setChartEpoch] = useState(0);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let removed = false;
    const build = (w: number, h: number) => {
      const c = createChart(el, {
        width: w,
        height: h,
        autoSize: false,
        layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8b8e98", fontFamily, fontSize, attributionLogo: true },
        grid: { vertLines: { visible: false }, horzLines: { color: "#ffffff0a" } },
        rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.06, bottom: 0.22 } },
        timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
        crosshair: { mode: CrosshairMode.Normal, vertLine: { color: "#ffffff30", labelBackgroundColor: "#2a2c32" }, horzLine: { color: "#ffffff30", labelBackgroundColor: "#2a2c32" } },
        handleScroll: CHART_SCROLL,
        handleScale: { mouseWheel: true },
        localization: { locale: "en-US" },
      });
      cs.current = c.addSeries(CandlestickSeries, {
        upColor: GREEN, downColor: RED, borderUpColor: GREEN, borderDownColor: RED, wickUpColor: GREEN, wickDownColor: RED, priceLineColor: GREEN,
        // Resting orders (TP, SL, stops, limits) stay on screen. The profit-target guide is not
        // in this list: a far target would flatten the candles, so it pins to the plot edge instead.
        autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
          const r = base();
          const ps = ordersRef.current.map((o) => o.price).filter((x) => x > 0);
          if (!r || !ps.length) return r;
          return { ...r, priceRange: { minValue: Math.min(r.priceRange.minValue, ...ps), maxValue: Math.max(r.priceRange.maxValue, ...ps) } };
        },
      });
      vol.current = c.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false });
      c.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      ma.current = c.addSeries(LineSeries, { color: "#ffffff55", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      chart.current = c;
      c.timeScale().subscribeVisibleLogicalRangeChange((r) => {
        if (r && r.from < 10) more.current?.();
      });
      const onCrosshair = (param: MouseEventParams<Time>) => {
        if (themeRef.current !== "ascii" || !param.point || param.time === undefined) {
          if (hoverRef.current) {
            hoverRef.current = null;
            setAsciiHover(null);
          }
          return;
        }
        const timeMs = typeof param.time === "number" ? param.time * 1000 : Date.parse(String(param.time));
        const bar = candlesRef.current.find((k) => t(k.time) === param.time) ?? candlesRef.current.find((k) => Math.floor(k.time / 1000) === param.time);
        const mapped = cs.current && param.point ? cs.current.coordinateToPrice(param.point.y) : null;
        const price = bar?.close ?? (mapped === null || mapped === undefined ? markRef.current ?? 0 : Number(mapped));
        if (!(price > 0) || !Number.isFinite(timeMs)) return;
        const next = { time: timeMs, price, x: param.point.x, y: param.point.y };
        hoverRef.current = next;
        setAsciiHover(next);
      };
      c.subscribeCrosshairMove(onCrosshair);
      setChartEpoch((n) => n + 1);
    };
    // A chart tab can paint at 0×0. Hold the library until the box has a real size, then follow it.
    const applySize = (w: number, h: number) => {
      if (removed || w < 2 || h < 2) return;
      const width = Math.floor(w);
      const next = Math.floor(h);
      if (!chart.current) build(width, next);
      else chart.current.resize(width, next);
    };
    const ro = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (!box) return;
      applySize(box.width, box.height);
    });
    ro.observe(el);
    if (el.clientHeight < 2) el.style.setProperty("min-height", `${height}px`);
    applySize(el.clientWidth, el.clientHeight || height);
    return () => {
      removed = true;
      ro.disconnect();
      chart.current?.remove();
      chart.current = cs.current = vol.current = ma.current = null;
      lines.current = [];
      fitted.current = "";
      first.current = null;
    };
  }, [height, fontFamily, fontSize]);

  // FX pairs quote 5 (JPY pair 3) decimals; the library's default would round EURUSD to 1.08
  useEffect(() => {
    if (!cs.current) return;
    cs.current.applyOptions({ priceFormat: precision === undefined ? { type: "price", precision: 2, minMove: 0.01 } : { type: "price", precision, minMove: 10 ** -precision } });
  }, [precision, chartEpoch]);

  useEffect(() => {
    if (!cs.current || !vol.current || !ma.current || candles.length === 0) return;
    // older bars were prepended: shift the view by as many bars so it does not jump
    const ts = chart.current?.timeScale();
    // keep the same stretch of time on screen when older bars arrive
    const grew = fitted.current === resetKey && first.current !== null && candles[0]!.time < first.current;
    const view = grew ? ts?.getVisibleRange() : null;
    first.current = candles[0]!.time;
    const hideVol = themeRef.current !== "default";
    // A price tick only moves the last bar. Redrawing every bar for it made the chart twitch.
    const was = drawn.current;
    drawn.current = { candles, resetKey, chartEpoch };
    const n = candles.length;
    if (was && was.resetKey === resetKey && was.chartEpoch === chartEpoch && fitted.current === resetKey && onlyLastBarMoved(was.candles, candles)) {
      const k = candles[n - 1]!;
      cs.current.update({ time: t(k.time), open: k.open, high: k.high, low: k.low, close: k.close });
      vol.current.update({ time: t(k.time), value: k.volume, color: hideVol ? "rgba(0,0,0,0)" : k.close >= k.open ? "rgba(60,227,98,.28)" : "rgba(255,73,83,.28)" });
      const avg = sma(candles.slice(-10), 10)[0];
      if (avg) ma.current.update({ time: t(avg.time), value: avg.value });
      return;
    }
    cs.current.setData(candles.map((k) => ({ time: t(k.time), open: k.open, high: k.high, low: k.low, close: k.close })));
    vol.current.setData(candles.map((k) => ({ time: t(k.time), value: k.volume, color: hideVol ? "rgba(0,0,0,0)" : k.close >= k.open ? "rgba(60,227,98,.28)" : "rgba(255,73,83,.28)" })));
    ma.current.setData(sma(candles, 10).map((p) => ({ time: t(p.time), value: p.value })));
    if (host.current) host.current.dataset.candles = String(candles.length);
    if (fitted.current !== resetKey) {
      // open on the latest ~120 bars, with the rest to scroll back into
      if (n > 130) ts?.setVisibleLogicalRange({ from: n - 120, to: n + 2 });
      else ts?.fitContent();
      fitted.current = resetKey;
    } else if (view) {
      ts?.setVisibleRange(view);
    }
    // still parked at the oldest bar (the user scrolled past it while this batch loaded): ask for the next one
    const t0 = setTimeout(() => {
      const r = chart.current?.timeScale().getVisibleLogicalRange();
      if (r && r.from < 10) more.current?.();
    }, 50);
    return () => clearTimeout(t0);
  }, [candles, resetKey, chartEpoch]);

  useEffect(() => {
    const s = cs.current;
    if (!s) return;
    for (const l of lines.current) s.removePriceLine(l);
    lines.current = marks
      .filter((m) => Number.isFinite(m.price) && m.price > 0)
      .map((m) => s.createPriceLine({ price: m.price, color: m.color, lineWidth: 1, lineStyle: m.dashed === false ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: m.title }));
  }, [marks, candles.length, chartEpoch]);

  useEffect(() => {
    applyChartTheme(theme, chart.current, cs.current, vol.current, ma.current, candlesRef.current);
    if (theme !== "ascii") {
      hoverRef.current = null;
      setAsciiHover(null);
    }
  }, [theme, chartEpoch]);

  const armButton = (spec: Omit<ArmDrag, "kind" | "pointer" | "startY" | "price" | "moved">, testId: string) => (
    <button
      type="button"
      className={`co-arm ${spec.bracket}`}
      data-hint={spec.bracket === "tp" ? "Drag to set a Take Profit" : "Drag to set a Stop Loss"}
      aria-label={spec.bracket === "tp" ? "Drag to set a Take Profit" : "Drag to set a Stop Loss"}
      data-testid={testId}
      onPointerDown={(e) => startArm(e, spec)}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      {spec.bracket === "tp" ? "TP" : "SL"}
    </button>
  );

  const header = theme === "ascii" && symbol && mark && mark > 0 ? asciiHeaderParts(symbol, mark, change, fmt) : null;

  return (
    <div className="chart-wrap" style={{ position: "relative" }} data-chart-theme={theme}>
      <div ref={host} className="chart-host" data-testid="price-chart" />
      <canvas ref={layer} className="chart-theme-layer" data-testid="chart-theme-layer" aria-hidden />
      {header && (
        <div className="chart-ascii-head" data-testid="chart-ascii-head">
          <span>{header.tag}</span>
          <b>{header.price}</b>
          {header.change && <em className={header.up ? "up" : "dn"}>{header.change}</em>}
        </div>
      )}
      {theme === "ascii" && asciiHover && (
        <div className="chart-ascii-tip" data-testid="chart-ascii-tip" style={{ left: Math.max(8, asciiHover.x + 12), top: Math.max(8, asciiHover.y - 28) }}>
          {formatAsciiHover(asciiHover.time, asciiHover.price, fmt)}
        </div>
      )}
      {(orders.length > 0 || guides.length > 0 || position || arming) && (
        <div className="chart-orders" ref={ordersBox}>
          {guides.map((g) => (
            <div key={g.id} ref={(el) => void (el ? tags.current.set(g.id, el) : tags.current.delete(g.id))} className="co target" title={g.title} role="img" aria-label={g.title} data-testid="chart-eval-target">
              <span className="co-tag">
                <span>{g.label}</span>
                {g.pnl !== undefined && Number.isFinite(g.pnl) && <span className="co-pnl up" data-testid="chart-eval-target-pnl">{formatBracketUsd(g.pnl)}</span>}
                <b>{fmt(g.price)}</b>
              </span>
            </div>
          ))}
          {position && (
            <div
              key={POSITION_TAG}
              ref={(el) => void (el ? tags.current.set(POSITION_TAG, el) : tags.current.delete(POSITION_TAG))}
              className="co pos"
              data-testid="chart-position"
              title={`${position.side === "long" ? "Long" : "Short"} ${position.size} at ${fmt(position.entry)}`}
            >
              <span className="co-tag">
                <span>{position.side === "long" ? "Long" : "Short"}</span>
                <span className={`co-pnl ${position.pnl < 0 ? "dn" : "up"}`} data-testid="chart-position-pnl">Net {formatBracketUsd(position.pnl)}</span>
                {armButton({ bracket: "tp", where: "position", entry: position.entry, side: position.side, size: position.size }, "drag-tp")}
                {armButton({ bracket: "sl", where: "position", entry: position.entry, side: position.side, size: position.size }, "drag-sl")}
                {onReversePosition && (
                  <button
                    type="button"
                    className="co-act"
                    data-hint="Reverse position"
                    aria-label="Reverse position"
                    title="Reverse position"
                    data-testid="chart-reverse"
                    disabled={positionAction !== null}
                    onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    onClick={(e) => { e.stopPropagation(); onReversePosition(); }}
                  >
                    {positionAction === "reverse" ? <i className="co-spin" aria-hidden /> : "⇄"}
                  </button>
                )}
                {onClosePosition && (
                  <button
                    type="button"
                    className="co-act close"
                    data-hint="Close position"
                    aria-label="Close position"
                    title="Close position"
                    data-testid="chart-close"
                    disabled={positionAction !== null}
                    onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    onClick={(e) => { e.stopPropagation(); onClosePosition(); }}
                  >
                    {positionAction === "close" ? <i className="co-spin" aria-hidden /> : "×"}
                  </button>
                )}
              </span>
            </div>
          )}
          {orders.map((o) => {
            const shown = dragging?.id === o.id ? dragging.price : o.price;
            const pnl = tagPnl(o.bracket, shown);
            return (
              <div
                key={o.id}
                ref={(el) => void (el ? tags.current.set(o.id, el) : tags.current.delete(o.id))}
                className={`co ${o.kind}${o.pending ? " pending" : ""}${dragging?.id === o.id ? " dragging" : ""}${onMoveOrder ? " movable" : ""}`}
                onPointerDown={(e) => startDrag(e, o)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                title={o.pending ? "Drag to move. Placed when the order fills." : onMoveOrder ? "Drag to move the order" : undefined}
                data-testid="chart-order"
                data-pending={o.pending ? "true" : undefined}
              >
                <span className="co-tag">
                  {onMoveOrder && <i className="co-grip" aria-hidden />}
                  <span>{o.label}</span>
                  {o.pending && <span className="co-when">on fill</span>}
                  {pnl !== undefined && <span className={`co-pnl ${pnl < 0 ? "dn" : "up"}`} data-testid="chart-order-pnl">{formatBracketUsd(pnl)}</span>}
                  <b>{fmt(shown)}</b>
                  {o.entry && (
                    <>
                      {armButton({ bracket: "tp", where: "order", orderId: o.entry.orderId, entry: o.entry.entry, side: o.entry.side, size: o.entry.size }, "drag-entry-tp")}
                      {armButton({ bracket: "sl", where: "order", orderId: o.entry.orderId, entry: o.entry.entry, side: o.entry.side, size: o.entry.size }, "drag-entry-sl")}
                    </>
                  )}
                  {onCancelOrder && (
                    <button type="button" aria-label={`Cancel ${o.label}`} onClick={() => onCancelOrder(o.id)}>
                      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                    </button>
                  )}
                </span>
              </div>
            );
          })}
          {arming && armPreview && (
            <div
              ref={(el) => void (el ? tags.current.set(PREVIEW_TAG, el) : tags.current.delete(PREVIEW_TAG))}
              className={`co preview ${arming.bracket}${armValid ? " dragging" : " bad"}`}
              data-testid="chart-bracket-preview"
              data-valid={armValid ? "true" : "false"}
            >
              <span className="co-tag">
                <span>{armPreview.text}</span>
                <b>{fmt(arming.price)}</b>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const CLEAR = "rgba(0,0,0,0)";

/** Same bars as before except for the newest one. */
export function onlyLastBarMoved(a: Candle[], b: Candle[]): boolean {
  if (a.length !== b.length || !b.length) return false;
  if (a[a.length - 1]!.time !== b[b.length - 1]!.time) return false;
  for (let i = 0; i < b.length - 1; i++) {
    const x = a[i]!, y = b[i]!;
    if (x !== y && (x.time !== y.time || x.open !== y.open || x.high !== y.high || x.low !== y.low || x.close !== y.close || x.volume !== y.volume)) return false;
  }
  return true;
}

function applyChartTheme(
  theme: ChartTheme,
  chart: IChartApi | null,
  cs: ISeriesApi<"Candlestick"> | null,
  vol: ISeriesApi<"Histogram"> | null,
  ma: ISeriesApi<"Line"> | null,
  candles: Candle[],
): void {
  if (!chart || !cs || !vol || !ma) return;
  const hide = theme !== "default";
  chart.applyOptions({
    layout: { background: { type: ColorType.Solid, color: hide ? THEME_BG : "transparent" } },
    grid: { vertLines: { visible: false }, horzLines: { visible: !hide, color: hide ? "transparent" : "#ffffff0a" } },
  });
  cs.applyOptions(hide
    ? { upColor: CLEAR, downColor: CLEAR, borderVisible: false, wickUpColor: CLEAR, wickDownColor: CLEAR, priceLineVisible: false }
    : { upColor: GREEN, downColor: RED, borderVisible: true, borderUpColor: GREEN, borderDownColor: RED, wickUpColor: GREEN, wickDownColor: RED, priceLineVisible: true });
  ma.applyOptions({ visible: !hide });
  if (candles.length) {
    vol.setData(candles.map((k) => ({
      time: t(k.time),
      value: k.volume,
      color: hide ? CLEAR : k.close >= k.open ? "rgba(60,227,98,.28)" : "rgba(255,73,83,.28)",
    })));
  }
}
