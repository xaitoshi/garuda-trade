import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatBracketUsd, tagPnl, type BracketSide, type ChartBracket } from "../lib/bracketPnl";
import { bracketDragPreview, bracketRejectMessage, entryBracketSideOk, positionBracketPriceOk, type BracketKind } from "../lib/dragBracket";
import { evalTargetPlacement } from "../lib/evalPassTarget";
import { pctSigned } from "../lib/format";
import {
  PRICE_AXIS_W,
  autoscalePrice,
  needsHistory,
  panIndex,
  plotOf,
  priceToY,
  reduceView,
  xToIndex,
  yToPrice,
  zoomIndex,
  zoomPrice,
  zoomPriceByDrag,
  type ChartView,
  type Plot,
  type ViewMeta,
} from "../lib/dotMatrix";
import { paintDotMatrix, type DotLine } from "./dotMatrixPaint";
import type { Candle } from "../lib/types";

const POSITION_TAG = "chart-pos";
const PREVIEW_TAG = "drag-preview";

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

/** Symbol, mark, and percent drawn inside the plot. The page header is left alone. */
export interface ChartReadout {
  label: string;
  price: number;
  changePct?: number;
}

const EMPTY_META: ViewMeta = { key: "", first: 0, count: 0, fitted: false };

function orderColor(kind: ChartOrder["kind"]): string {
  if (kind === "tp") return "#f69f45";
  if (kind === "sl") return "#ff5f6d";
  if (kind === "stop") return "#bbb4fb";
  if (kind === "buy") return "#3ddc97";
  if (kind === "sell") return "#ff5f6d";
  return "#c9cbd2";
}

/**
 * `onNeedMore` is called when the user scrolls close to the oldest bar; when the parent then supplies a longer history
 * (older bars prepended) the view stays where it was instead of jumping.
 */
export function PriceChart({ candles, marks, resetKey, height = 440, onNeedMore, orders = [], guides = [], position, onCancelOrder, onMoveOrder, onPlacePositionBracket, onSetEntryBracket, onBracketReject, fmt = (p: number) => p.toFixed(2), precision, fontFamily = "Inter, system-ui, sans-serif", fontSize = 11, readout }: {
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
  /** Release of a drag that started on a resting entry's TP or SL button. */
  onSetEntryBracket?: (orderId: string, kind: BracketKind, price: number) => void;
  /** A release that was on the wrong side, or otherwise not placed. */
  onBracketReject?: (message: string) => void;
  fmt?: (p: number) => string;
  /** Fixed price decimals for the axis and crosshair (the FX pairs). Other markets keep the library default. */
  precision?: number;
  /** Desk passes the pixel face. The main terminal keeps Inter. Used only inside this pane. */
  fontFamily?: string;
  fontSize?: number;
  readout?: ChartReadout;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tags = useRef(new Map<string, HTMLDivElement>());
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const ordersBox = useRef<HTMLDivElement>(null);
  const positionRef = useRef(position);
  positionRef.current = position;
  const more = useRef(onNeedMore);
  more.current = onNeedMore;
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const lockRef = useRef(false);
  /** Last history window applied to the view. Pan and zoom do not write this, so a live tick can follow or prepend. */
  const frame = useRef<{ key: string; first: number; count: number; fitted: boolean; w: number } | null>(null);
  const pristine = useRef(true);
  const moreAt = useRef(0);
  const scaleRef = useRef<{ range: { min: number; max: number }; plot: Plot; view: ChartView } | null>(null);

  type MoveDrag = { kind: "move"; id: string; pointer: number; startY: number; price: number; moved: boolean };
  type ArmDrag = { kind: "arm"; pointer: number; startY: number; price: number; moved: boolean; bracket: BracketKind; where: "position" | "order"; orderId?: string; entry: number; side: BracketSide; size: number };
  const drag = useRef<MoveDrag | ArmDrag | null>(null);
  const [dragging, setDragging] = useState<{ id: string; price: number } | null>(null);
  const [arming, setArming] = useState<ArmDrag | null>(null);
  const [view, setView] = useState<ChartView>({ from: 0, to: 20, price: null });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);

  const formatPrice = (p: number) =>
    precision !== undefined
      ? p.toLocaleString("en-US", { minimumFractionDigits: precision, maximumFractionDigits: precision })
      : fmt(p);

  const askMore = (from: number) => {
    if (!needsHistory({ from, to: from + 1, price: null })) return;
    const now = Date.now();
    if (now - moreAt.current < 400) return;
    moreAt.current = now;
    more.current?.();
  };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let removed = false;
    const applySize = (w: number, h: number) => {
      if (removed || w < 2 || h < 2) return;
      const width = Math.round(w);
      const next = Math.round(h);
      setSize((s) => (s.w === width && s.h === next ? s : { w: width, h: next }));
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
    };
  }, [height]);

  useEffect(() => {
    const plotWidth = Math.max(0, size.w - PRICE_AXIS_W);
    const times = candles.map((c) => c.time);
    const first = times[0] ?? 0;
    const count = times.length;
    const wide = plotWidth >= 2;
    const prev = frame.current;
    if (prev && prev.key !== resetKey) pristine.current = true;
    const resizeFit = Boolean(prev && prev.key === resetKey && pristine.current && wide && Math.abs(prev.w - plotWidth) >= 8);
    if (prev && prev.key === resetKey && prev.first === first && prev.count === count && prev.fitted === wide && !resizeFit) return;
    const meta: ViewMeta = prev && prev.key === resetKey && !resizeFit
      ? { key: prev.key, first: prev.first, count: prev.count, fitted: prev.fitted }
      : EMPTY_META;
    const next = reduceView(meta, viewRef.current, { key: resetKey, times, plotWidth });
    const price = resizeFit ? viewRef.current.price : next.view.price;
    const view = price === next.view.price ? next.view : { ...next.view, price };
    frame.current = { key: next.meta.key, first: next.meta.first, count: next.meta.count, fitted: next.meta.fitted && wide, w: wide ? plotWidth : 0 };
    viewRef.current = view;
    setView((current) => (current.from === view.from && current.to === view.to && current.price === view.price ? current : view));
  }, [candles, resetKey, size.w]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      if (needsHistory(viewRef.current) && candlesRef.current.length > 0) more.current?.();
    }, 60);
    return () => window.clearTimeout(id);
  }, [candles, resetKey]);

  const pointerPrice = (clientY: number) => {
    const r = host.current?.getBoundingClientRect();
    const s = scaleRef.current;
    if (!r || !s) return null;
    const p = yToPrice(clientY - r.top, s.range, s.plot);
    return Number.isFinite(p) && p > 0 ? Number(p.toPrecision(6)) : null;
  };
  const lockChart = () => {
    lockRef.current = true;
    setHover(null);
  };
  const unlockChart = () => {
    lockRef.current = false;
  };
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

  const localPoint = (e: { clientX: number; clientY: number }) => {
    const r = host.current?.getBoundingClientRect();
    if (!r) return null;
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };

  const pan = useRef<{ pointer: number; x: number; y: number; view: ChartView; mode: "time" | "price"; range: { min: number; max: number } | null } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; anchor: number; view: ChartView } | null>(null);

  const commitView = (next: ChartView) => {
    viewRef.current = next;
    setView(next);
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (lockRef.current || e.button !== 0) return;
    const pt = localPoint(e);
    if (!pt) return;
    pointers.current.set(e.pointerId, { x: pt.x, y: pt.y });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (pointers.current.size >= 2) {
      const pts = [...pointers.current.values()];
      const a = pts[0];
      const b = pts[1];
      if (a && b) {
        const plot = plotOf(pt.w, pt.h);
        pinch.current = {
          dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          anchor: xToIndex((a.x + b.x) / 2, viewRef.current, plot),
          view: viewRef.current,
        };
      }
      pan.current = null;
      setHover(null);
      return;
    }
    pan.current = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      view: viewRef.current,
      mode: pt.x >= pt.w - PRICE_AXIS_W ? "price" : "time",
      range: scaleRef.current?.range ?? null,
    };
    setHover(null);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const pt = localPoint(e);
    if (!pt) return;
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: pt.x, y: pt.y });
    const fingers = pinch.current;
    if (fingers && pointers.current.size >= 2) {
      const pts = [...pointers.current.values()];
      const a = pts[0];
      const b = pts[1];
      if (!a || !b) return;
      const plot = plotOf(pt.w, pt.h);
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      pristine.current = false;
      const next = zoomIndex(fingers.view, fingers.anchor, dist / fingers.dist, candlesRef.current.length, plot.right - plot.left);
      commitView(next);
      askMore(next.from);
      return;
    }
    const p = pan.current;
    if (p && p.pointer === e.pointerId) {
      const plot = plotOf(pt.w, pt.h);
      if (p.mode === "price" && p.range) {
        commitView({ ...p.view, price: zoomPriceByDrag(p.range, e.clientY - p.y) });
        return;
      }
      const span = p.view.to - p.view.from || 1;
      const dIndex = -((e.clientX - p.x) / Math.max(1, plot.right - plot.left)) * span;
      pristine.current = false;
      const next = panIndex(p.view, dIndex, candlesRef.current.length);
      commitView(next);
      askMore(next.from);
      return;
    }
    if (lockRef.current || pan.current) return;
    if (pt.x >= pt.w - PRICE_AXIS_W || pt.y >= pt.h - 26) {
      setHover(null);
      return;
    }
    const plot = plotOf(pt.w, pt.h);
    const idx = Math.round(xToIndex(pt.x, viewRef.current, plot));
    if (idx < 0 || idx >= candlesRef.current.length) setHover(null);
    else setHover((h) => (h === idx ? h : idx));
  };
  const endPointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pan.current?.pointer === e.pointerId) {
      askMore(viewRef.current.from);
      pan.current = null;
    }
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (lockRef.current) return;
    const pt = localPoint(e);
    if (!pt) return;
    if (pt.x >= pt.w - PRICE_AXIS_W) {
      commitView({ ...viewRef.current, price: null });
      return;
    }
    const plotWidth = Math.max(0, pt.w - PRICE_AXIS_W);
    const times = candlesRef.current.map((c) => c.time);
    const prev = frame.current;
    const next = reduceView(
      prev ? { key: prev.key, first: prev.first, count: prev.count, fitted: false } : EMPTY_META,
      viewRef.current,
      { key: resetKey, times, plotWidth },
    );
    pristine.current = true;
    frame.current = { key: next.meta.key, first: next.meta.first, count: next.meta.count, fitted: next.meta.fitted, w: plotWidth };
    commitView(next.view);
  };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (lockRef.current) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const plot = plotOf(rect.width, rect.height);
      const factor = Math.exp(-e.deltaY * 0.0012);
      setView((v) => {
        if (x >= rect.width - PRICE_AXIS_W) {
          const range = v.price ?? scaleRef.current?.range;
          if (!range) return v;
          return { ...v, price: zoomPrice(range, yToPrice(y, range, plot), factor) };
        }
        pristine.current = false;
        const next = zoomIndex(v, xToIndex(x, v, plot), factor, candlesRef.current.length, plot.right - plot.left);
        askMore(next.from);
        viewRef.current = next;
        return next;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const hostEl = host.current;
    if (!canvas || !hostEl || size.w < 2 || size.h < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const bw = Math.round(size.w * dpr);
    const bh = Math.round(size.h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const plot = plotOf(size.w, size.h);
    const orderPrices = orders.map((o) => o.price).filter((p) => p > 0);
    const range = view.price ?? autoscalePrice(candles, view.from, view.to, orderPrices);
    scaleRef.current = range ? { range, plot, view } : null;
    const paneH = ordersBox.current?.clientHeight || plot.bottom - plot.top;

    const place = (id: string, price: number) => {
      const el = tags.current.get(id);
      if (!el) return;
      if (!range) {
        el.style.visibility = "hidden";
        return;
      }
      const y = priceToY(price, range, plot);
      el.style.visibility = "visible";
      el.style.transform = `translateY(${Math.round(y)}px)`;
    };
    const placeGuide = (id: string, price: number) => {
      const el = tags.current.get(id);
      if (!el) return;
      if (!range) {
        el.style.visibility = "hidden";
        delete el.dataset.placement;
        return;
      }
      const y = priceToY(price, range, plot);
      const placement = evalTargetPlacement(y, paneH);
      if (!placement) {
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

    const lines: DotLine[] = [];
    const pushLine = (price: number, color: string, gap: number, diameter: number, alpha: number) => {
      if (!(price > 0) || !Number.isFinite(price)) return;
      lines.push({ price, color, gap, diameter, alpha });
    };
    for (const g of guides) {
      if (!range) continue;
      const placement = evalTargetPlacement(priceToY(g.price, range, plot), paneH);
      if (placement === "line") pushLine(g.price, "#e7c36a", 10, 3.4, 0.9);
    }
    for (const o of orders) {
      const price = dragging?.id === o.id ? dragging.price : o.price;
      const active = dragging?.id === o.id;
      pushLine(price, orderColor(o.kind), o.kind === "sl" || o.kind === "stop" ? 7 : 9, active ? 4.2 : 3.4, o.pending && !active ? 0.55 : 0.92);
    }
    if (position && !marks.some((m) => m.price > 0 && Math.abs(m.price - position.entry) <= Math.abs(position.entry) * 1e-8 + 1e-6)) {
      pushLine(position.entry, "#f2f0f0", 8, 3.4, 0.85);
    }
    for (const m of marks) {
      const breach = m.title === "BREACH";
      pushLine(m.price, breach ? "#ff5f6d" : m.color || "#f2f0f0", breach ? 7 : 8, breach ? 3 : 3.4, breach ? 0.75 : 0.85);
    }
    const live = readout?.price && readout.price > 0 ? readout.price : candles[candles.length - 1]?.close;
    if (live && live > 0) pushLine(live, "#ff5f01", 8, 3.6, 1);
    if (arming?.moved) pushLine(arming.price, arming.bracket === "tp" && armValid ? "#f69f45" : "#ff5f6d", 8, 3.8, armValid ? 1 : 0.65);

    for (const o of orders) place(o.id, dragging?.id === o.id ? dragging.price : o.price);
    for (const g of guides) placeGuide(g.id, g.price);
    if (position) place(POSITION_TAG, position.entry);
    if (arming?.moved) place(PREVIEW_TAG, arming.price);

    const priceText = readout && readout.price > 0 ? formatPrice(readout.price) : candles.length ? formatPrice(candles[candles.length - 1]!.close) : "";
    paintDotMatrix(ctx, {
      plot,
      candles,
      view,
      range,
      lines,
      marks,
      livePrice: live && live > 0 ? live : null,
      hoverIndex: hover,
      fmt: formatPrice,
      fontFamily,
      fontSize,
      dpr,
      readout: priceText
        ? {
            label: readout?.label ?? "MARK",
            price: priceText,
            up: (readout?.changePct ?? 0) >= 0,
            ...(readout?.changePct !== undefined ? { change: pctSigned(readout.changePct, 2) } : {}),
          }
        : null,
    });
  }, [armValid, arming, candles, dragging, fontFamily, fontSize, guides, hover, marks, orders, position, precision, readout, view, size, fmt]);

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

  return (
    <div className="chart-wrap led" style={{ position: "relative", height }}>
      <div
        ref={host}
        className="chart-host"
        style={{ height, position: "relative" }}
        data-testid="price-chart"
        data-candles={candles.length}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={() => setHover(null)}
        onDoubleClick={onDoubleClick}
      >
        <canvas ref={canvasRef} aria-hidden />
      </div>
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
