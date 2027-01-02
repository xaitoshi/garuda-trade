import { useEffect, useRef, useState } from "react";
import { dispose, init, registerOverlay, type Chart, type Crosshair, type DataLoaderGetBarsParams, type KLineData, type OverlayCreate, type YAxis } from "klinecharts";
import { formatBracketUsd, tagPnl, type BracketSide, type ChartBracket } from "../lib/bracketPnl";
import { useChartTheme, type ChartTheme } from "../lib/chartTheme";
import { asciiHeaderParts, formatAsciiHover, paintAscii, paintDotted, sizeCanvas, THEME_BG } from "../lib/chartThemePaint";
import { bracketDragPreview, bracketRejectMessage, entryBracketSideOk, positionBracketPriceOk, type BracketKind } from "../lib/dragBracket";
import { evalTargetPlacement } from "../lib/evalPassTarget";
import { autoPrecision, barChanges, chartDate, onlyLastBarMoved, periodOf } from "../lib/chartData";
import { INDICATORS, readDrawings, setHoverBar, useChartTools, writeDrawings, type DrawTool, type Drawing } from "../lib/chartTools";
import { countdown } from "../lib/timeframes";
import type { Candle } from "../lib/types";
import { ChartRail } from "./ChartTools";

const POSITION_TAG = "chart-pos";
const PREVIEW_TAG = "drag-preview";
const PANE = "candle_pane";
const VOL_AXIS = "vol";
const DRAW_GROUP = "draw";
const MARK_GROUP = "mark";
/** How much of the plot the volume bars may take. */
const VOL_SHARE = 0.18;
const NO_LEGEND = () => ({ name: "", calcParamsText: "", features: [], legends: [] });
/** Bars on screen when a market opens. */
const OPEN_BARS = 120;
/** Under this width a candle has no body, only a line. A narrow screen opens with fewer bars instead. */
const MIN_OPEN_SPACE = 6;
/** The chart library shows the crosshair after a finger has rested for 500 ms. */
const HOLD_MS = 480;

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
const ORANGE = "#ff5f01";
const CLEAR = "rgba(0,0,0,0)";
const toBar = (k: Candle): KLineData => ({ timestamp: k.time, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume });

registerOverlay({
  name: "rectangle",
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates: [a, b] }) => (a && b ? [{ type: "polygon", attrs: { coordinates: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }] }, styles: { style: "stroke_fill" } }] : []),
});
/** A price level with its name on the line and the price on the axis. Not interactive. */
registerOverlay<{ title: string; color: string; dashed: boolean; text: string }>({
  name: "level",
  totalStep: 2,
  createPointFigures: ({ coordinates: [a], bounding, overlay: { extendData: d } }) => (a ? [
    { type: "line", ignoreEvent: true, attrs: { coordinates: [{ x: 0, y: a.y }, { x: bounding.width, y: a.y }] }, styles: { style: d.dashed ? "dashed" : "solid", color: d.color, size: 1, dashedValue: [3, 3] } },
    { type: "text", ignoreEvent: true, attrs: { x: bounding.width, y: a.y, text: d.title, align: "right", baseline: "middle" }, styles: { color: "#111112", backgroundColor: d.color, size: 11, borderRadius: 2, borderSize: 0, paddingLeft: 5, paddingRight: 5, paddingTop: 3, paddingBottom: 3 } },
  ] : []),
  createYAxisFigures: ({ coordinates: [a], overlay: { extendData: d } }) => (a ? { type: "text", ignoreEvent: true, attrs: { x: 0, y: a.y, text: d.text, align: "left", baseline: "middle" }, styles: { color: "#111112", backgroundColor: d.color, size: 11, borderRadius: 2, borderSize: 0, paddingLeft: 6, paddingRight: 6, paddingTop: 3, paddingBottom: 3 } } : []),
});

/**
 * `onNeedMore` is called when the user scrolls close to the oldest bar; when the parent then supplies a longer history
 * (older bars prepended) the view stays where it was instead of jumping.
 */
export function PriceChart({ candles, marks, resetKey, height = 440, onNeedMore, orders = [], guides = [], position, onCancelOrder, onMoveOrder, onPlacePositionBracket, onClosePosition, onReversePosition, positionAction = null, onSetEntryBracket, onBracketReject, fmt = (p: number) => p.toFixed(2), precision, fontFamily = "Inter, system-ui, sans-serif", fontSize = 11, symbol, mark, change, barMs }: {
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
  /** Length of one bar, for the time left under the live price. */
  barMs?: number;
}) {
  const theme = useChartTheme();
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLCanvasElement>(null);
  const chart = useRef<Chart | null>(null);
  /** Pushes a live bar into the chart, and hands over older bars once the chart asks for them. */
  const push = useRef<((k: KLineData) => void) | null>(null);
  const wantOlder = useRef<DataLoaderGetBarsParams["callback"] | null>(null);
  const { indicators, drawing, type, magnet } = useChartTools();
  const [tool, setTool] = useState<DrawTool | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drawings, setDrawings] = useState(0);
  /** The price scale was stretched by hand and no longer follows the bars. */
  const [stretched, setStretched] = useState(false);
  /** The newest bar is scrolled out of sight. */
  const [away, setAway] = useState(false);
  const clock = useRef<HTMLSpanElement>(null);
  const barMsRef = useRef(barMs);
  barMsRef.current = barMs;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const symbolRef = useRef(symbol ?? "");
  symbolRef.current = symbol ?? "";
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
      const s = priceAxis();
      if (s) {
        const plot = chart.current?.getSize(PANE, "main");
        if (ordersBox.current && plot) {
          ordersBox.current.style.height = `${plot.height}px`;
          ordersBox.current.style.width = `${plot.width}px`;
        }
        setStretched(!autoScaled(s)); // no re-render while it stays the same
        const all = chart.current?.getDataList() ?? [];
        const newest = all[all.length - 1];
        setAway(all.length > 0 && (chart.current?.getVisibleRange().realTo ?? 0) < all.length);
        if (clock.current && plot) {
          const left = newest && barMsRef.current ? newest.timestamp + barMsRef.current - Date.now() : -1;
          const y = newest ? yAt(s, newest.close) : null;
          const show = left > 0 && y !== null && y > 0 && y < plot.height - 24;
          clock.current.style.visibility = show ? "visible" : "hidden";
          if (show) {
            const text = countdown(left);
            if (clock.current.textContent !== text) clock.current.textContent = text;
            clock.current.style.transform = `translate(${plot.width}px,${Math.round(y) + 9}px)`;
          }
        }
        const place = (id: string, price: number) => {
          const el = tags.current.get(id);
          if (!el) return;
          const y = yAt(s, price);
          el.style.visibility = y === null ? "hidden" : "visible";
          if (y !== null) el.style.transform = `translateY(${Math.round(y)}px)`;
        };
        // The profit target does not stretch the scale. Off the plot, the chip pins to that edge.
        const placeGuide = (id: string, price: number) => {
          const el = tags.current.get(id);
          if (!el) return;
          const y = yAt(s, price);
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

  const priceAxis = (): YAxis | undefined => chart.current?.getYAxes({ paneId: PANE }).find((a) => a.id !== VOL_AXIS);

  const paintThemeLayer = () => {
    const mode = themeRef.current;
    const canvas = layer.current;
    const c = chart.current;
    const axis = priceAxis();
    const volume = c?.getYAxes({ paneId: PANE, id: VOL_AXIS })[0];
    if (!canvas || !c || !axis) return;
    if (mode === "default") {
      canvas.style.visibility = "hidden";
      return;
    }
    const pane = c.getSize(PANE, "main");
    if (!pane) return;
    const ctx = sizeCanvas(canvas, pane.width, pane.height, window.devicePixelRatio || 1);
    if (!ctx) return;
    canvas.style.visibility = "visible";
    const input = {
      ctx,
      paneW: pane.width,
      paneH: pane.height,
      candles: candlesRef.current,
      xOf: (timeMs: number) => {
        const x = (c.convertToPixel({ timestamp: timeMs }, { paneId: PANE }) as { x?: number }).x;
        return x !== undefined && Number.isFinite(x) ? x : null;
      },
      yOf: (price: number) => yAt(axis, price),
      volYOf: (v: number) => (volume ? yAt(volume, v) : null),
      livePrice: markRef.current ?? candlesRef.current[candlesRef.current.length - 1]?.close ?? null,
    };
    if (mode === "dotted") paintDotted(input);
    else paintAscii(input);
  };
  /** Fits the price scale to the bars again. */
  const resetScale = () => chart.current?.overrideYAxis({ id: priceAxis()?.id, paneId: PANE });
  const pointerPrice = (clientY: number) => {
    const r = host.current?.getBoundingClientRect();
    const s = priceAxis();
    if (!r || !s) return null;
    const p = s.convertFromPixel(clientY - r.top);
    return Number.isFinite(p) ? Number(p.toPrecision(6)) : null;
  };
  const lockChart = () => { chart.current?.setScrollEnabled(false); chart.current?.setZoomEnabled(false); };
  const unlockChart = () => { chart.current?.setScrollEnabled(true); chart.current?.setZoomEnabled(true); };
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
    const build = () => {
      const text = { family: fontFamily, size: fontSize, weight: "normal" };
      const tag = { ...text, color: "#f4f4f5", backgroundColor: "#2a2c32", borderSize: 0, borderRadius: 2 };
      const c = init(el, {
        locale: "en-US",
        timezone: "Etc/UTC",
        formatter: { formatDate: ({ timestamp, template }) => chartDate(timestamp, template) },
        // a phone shows the bar's prices over the top of the chart: keep the candles below them
        layout: { yAxis: { gap: { top: window.matchMedia("(max-width:820px)").matches ? 0.2 : 0.06, bottom: 0.22 } } },
        styles: {
          grid: { horizontal: { color: "#ffffff0a", style: "solid" }, vertical: { show: false } },
          candle: {
            bar: { compareRule: "current_open", upColor: GREEN, downColor: RED, noChangeColor: GREEN, upBorderColor: GREEN, downBorderColor: RED, noChangeBorderColor: GREEN, upWickColor: GREEN, downWickColor: RED, noChangeWickColor: GREEN },
            priceMark: { high: { show: false }, low: { show: false }, last: { compareRule: "current_open", upColor: GREEN, downColor: RED, noChangeColor: GREEN, line: { style: "dashed", dashedValue: [2, 2] }, text: { ...text, color: "#0b0b0c", borderSize: 0, borderRadius: 2 } } },
            tooltip: { showRule: "none" },
          },
          indicator: {
            bars: [{ upColor: "rgba(60,227,98,.28)", downColor: "rgba(255,73,83,.28)", noChangeColor: "rgba(60,227,98,.28)" }],
            lines: ["#d6d7dd", ORANGE, "#6aa8ff", "#c58bff", "#ffd166"].map((color) => ({ color, size: 1, smooth: false, style: "solid" as const, dashedValue: [2, 2] })),
            tooltip: { offsetLeft: 6, offsetTop: 4, title: { ...text, color: "#8b8e98" }, legend: { ...text, color: "#8b8e98" } },
          },
          xAxis: { size: 26, axisLine: { show: false }, tickLine: { show: false }, tickText: { ...text, color: "#8b8e98" } },
          yAxis: { size: "auto", axisLine: { show: false }, tickLine: { show: false }, tickText: { ...text, color: "#8b8e98" } },
          separator: { color: "#ffffff12", activeBackgroundColor: "#ffffff14" },
          crosshair: { horizontal: { line: { color: "#ffffff40" }, text: tag }, vertical: { line: { color: "#ffffff40" }, text: tag } },
          overlay: {
            point: { color: ORANGE, borderColor: "#ff5f0140", activeColor: ORANGE, activeBorderColor: "#ff5f0140", radius: 4, activeRadius: 5 },
            line: { color: ORANGE, size: 1.5 },
            rect: { color: "#ff5f0126" },
            polygon: { color: "#ff5f011f", borderColor: ORANGE, borderSize: 1 },
            text: { ...text, color: "#f4f4f5", backgroundColor: "#ff5f01cc", borderSize: 0 },
          },
        },
      });
      if (!c) return;
      chart.current = c;
      c.createYAxis({ id: VOL_AXIS, paneId: PANE, needWidget: false, scrollZoomEnabled: false, gap: { top: 0, bottom: 0 }, createRange: () => {
        const to = Math.max(1, ...c.getDataList().slice(c.getVisibleRange().realFrom, c.getVisibleRange().realTo).map((k) => k.volume ?? 0)) / VOL_SHARE;
        return { from: 0, to, range: to, realFrom: 0, realTo: to, realRange: to, displayFrom: 0, displayTo: to, displayRange: to };
      } });
      // Resting orders (TP, SL, stops, limits) stay on screen. The profit-target guide does not stretch the scale: a far
      // target would flatten the candles, so it pins to the plot edge instead.
      c.overrideYAxis({
        id: priceAxis()?.id, // without it the volume axis would get this range too
        paneId: PANE,
        createRange: ({ defaultRange: r }) => {
          // Looking at old bars: today's orders would only flatten them.
          const now = c.getVisibleRange().realTo >= c.getDataList().length;
          const ps = now ? ordersRef.current.map((o) => o.price).filter((x) => x > 0) : [];
          const pad = (r.to - r.from) * 0.04;
          const from = Math.min(r.from, ...ps.map((p) => p - pad)), to = Math.max(r.to, ...ps.map((p) => p + pad));
          if (!Number.isFinite(from) || !Number.isFinite(to) || (from === r.from && to === r.to)) return r;
          return { from, to, range: to - from, realFrom: from, realTo: to, realRange: to - from, displayFrom: from, displayTo: to, displayRange: to - from };
        },
      });
      // A date cut in half by the edge is worse than none.
      c.overrideXAxis({ createTicks: ({ defaultTicks, bounding }) => defaultTicks.filter((x) => x.coord > 20 && x.coord < bounding.width - 20) });
      c.subscribeAction("onVisibleRangeChange", () => {
        if (c.getDataList().length && c.getVisibleRange().from < 10) more.current?.();
      });
      c.subscribeAction("onCrosshairChange", (data) => {
        const at = data as Crosshair | undefined;
        // the library reports only the place, not the bar
        const all = c.getDataList();
        const i = at?.x === undefined ? undefined : (c.convertFromPixel([{ x: at.x }], { paneId: PANE }) as { dataIndex?: number }[])[0]?.dataIndex;
        const bar = i === undefined ? undefined : all[Math.min(all.length - 1, Math.max(0, i))];
        setHoverBar(bar && i !== undefined ? { bar, prevClose: all[i - 1]?.close } : null);
        if (themeRef.current !== "ascii" || !bar || at?.x === undefined || at.y === undefined || at.paneId !== PANE) {
          if (hoverRef.current) {
            hoverRef.current = null;
            setAsciiHover(null);
          }
          return;
        }
        const next = { time: bar.timestamp, price: bar.close, x: at.x, y: at.y };
        hoverRef.current = next;
        setAsciiHover(next);
      });
      c.getDom(PANE, "yAxis")?.classList.add("ch-axis");
      setChartEpoch((n) => n + 1);
    };
    // A chart tab can paint at 0×0. Hold the library until the box has a real size, then follow it.
    const applySize = (w: number, h: number) => {
      if (removed || w < 2 || h < 2) return;
      if (!chart.current) build();
      else chart.current.resize();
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
      setHoverBar(null);
      if (chart.current) dispose(el);
      chart.current = push.current = wantOlder.current = drawn.current = null;
    };
  }, [height, fontFamily, fontSize]);

  // Bars. The chart asks for older ones itself when it is scrolled to its left edge.
  useEffect(() => {
    const c = chart.current;
    if (!c || candles.length === 0) return;
    const was = drawn.current;
    const n = candles.length;
    if (host.current) host.current.dataset.candles = String(n);
    if (!was || was.resetKey !== resetKey || was.chartEpoch !== chartEpoch) {
      drawn.current = { candles, resetKey, chartEpoch };
      const plot = c.getSize(PANE, "main")?.width ?? 600;
      c.setBarSpace(Math.min(24, Math.max(MIN_OPEN_SPACE, plot / (Math.min(n, OPEN_BARS) + 4))));
      c.setOffsetRightDistance(Math.min(40, plot * 0.04));
      wantOlder.current = null;
      resetScale();
      c.setPeriod(periodOf(candles));
      c.setSymbol({ ticker: symbolRef.current || "PRICE", pricePrecision: precision ?? autoPrecision(candles[n - 1]!.close), volumePrecision: 0 });
      c.setDataLoader({
        getBars: ({ type, callback }) => {
          const all = candlesRef.current;
          if (type === "init") {
            drawn.current = { candles: all, resetKey, chartEpoch };
            return callback(all.map(toBar), { forward: true });
          }
          if (type !== "forward") return callback([], false);
          const have = drawn.current?.candles ?? [];
          const older = barChanges(have, all)?.older ?? [];
          if (older.length) {
            drawn.current = { candles: [...older, ...have], resetKey, chartEpoch };
            return callback(older.map(toBar), { forward: true });
          }
          wantOlder.current = callback;
          more.current?.();
        },
        subscribeBar: ({ callback }) => { push.current = callback; },
        unsubscribeBar: () => { push.current = null; },
      });
      return;
    }
    // A price tick only moves the last bar. Redrawing every bar for it made the chart twitch.
    if (was.candles.length === n && onlyLastBarMoved(was.candles, candles)) {
      drawn.current = { candles, resetKey, chartEpoch };
      push.current?.(toBar(candles[n - 1]!));
      return;
    }
    const diff = barChanges(was.candles, candles);
    if (!diff) {
      // A finished bar was revised: fill again and stay at the same place.
      const right = c.getOffsetRightDistance();
      const seen = c.getDataList()[Math.max(0, c.getVisibleRange().realTo - 1)]?.timestamp;
      const atEnd = c.getVisibleRange().realTo >= c.getDataList().length;
      wantOlder.current = null;
      c.resetData();
      c.setOffsetRightDistance(right);
      if (!atEnd && seen !== undefined) c.scrollToTimestamp(seen);
      return;
    }
    const kept = [...was.candles.slice(0, -1), ...diff.newer];
    for (const k of diff.newer) push.current?.(toBar(k));
    const give = diff.older.length ? wantOlder.current : null;
    drawn.current = { candles: give ? candles : kept, resetKey, chartEpoch };
    if (give) {
      wantOlder.current = null;
      give(diff.older.map(toBar), { forward: true });
    }
  }, [candles, resetKey, chartEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

  // An order moved or appeared: the price scale makes room for it.
  const orderPrices = orders.map((o) => o.price).join();
  useEffect(() => {
    const axis = priceAxis();
    if (axis && autoScaled(axis)) resetScale();
  }, [orderPrices, chartEpoch]);

  // Entry and breach levels
  const hasBars = candles.length > 0;
  useEffect(() => {
    const c = chart.current;
    if (!c || !hasBars) return;
    c.removeOverlay({ groupId: MARK_GROUP });
    for (const m of marks) {
      if (!(m.price > 0) || !Number.isFinite(m.price)) continue;
      c.createOverlay({ name: "level", groupId: MARK_GROUP, paneId: PANE, lock: true, zLevel: 1, points: [{ value: m.price }], extendData: { title: m.title, color: m.color, dashed: m.dashed !== false, text: fmtRef.current(m.price) } });
    }
  }, [marks, hasBars, chartEpoch]);

  // Indicators
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    for (const x of INDICATORS) {
      const on = indicators.includes(x.id) && (theme === "default" || x.own || x.id === "VOL");
      const there = c.getIndicators({ name: x.id }).length > 0;
      if (there && !on) c.removeIndicator({ name: x.id });
      if (there || !on) continue;
      if (x.own) c.createIndicator({ name: x.id, calcParams: [...x.params], paneId: `pane_${x.id}`, ...(x.id === "MACD" ? {} : { precision: 2 }) });
      else c.createIndicator({ name: x.id, calcParams: [...x.params], paneId: PANE, ...(x.id === "VOL" ? { yAxisId: VOL_AXIS } : {}), createTooltipDataSource: NO_LEGEND }, true);
      if (x.own) c.setPaneOptions({ id: `pane_${x.id}`, height: 76, minHeight: 50, dragEnabled: true });
    }
  }, [indicators, theme, chartEpoch]);

  // Drawings: kept per market in this browser
  const save = () => {
    const list = (chart.current?.getOverlays({ groupId: DRAW_GROUP }) ?? [])
      .map((o): Drawing => ({ name: o.name as DrawTool, points: o.points.filter((p) => p.timestamp !== undefined && p.value !== undefined).map((p) => ({ timestamp: p.timestamp!, value: p.value! })) }))
      .filter((d) => d.points.length > 0);
    writeDrawings(symbolRef.current, list);
    setDrawings(list.length);
  };
  const overlay = (name: DrawTool, points?: Drawing["points"]): OverlayCreate => ({
    name,
    groupId: DRAW_GROUP,
    paneId: PANE,
    mode: magnet ? "weak_magnet" : "normal",
    ...(points ? { points } : {}),
    onDrawEnd: () => { setTool(null); setTimeout(save, 0); },
    onPressedMoveEnd: () => { setTimeout(save, 0); },
    onSelected: ({ overlay: o }) => { setSelected(o.id); },
    onDeselected: () => { setSelected(null); },
  });
  useEffect(() => {
    const c = chart.current;
    if (!c || !hasBars) return;
    setSelected(null);
    c.removeOverlay({ groupId: DRAW_GROUP });
    const list = readDrawings(symbolRef.current);
    for (const d of list) c.createOverlay(overlay(d.name, d.points));
    setDrawings(list.length);
  }, [resetKey, hasBars, chartEpoch]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { chart.current?.overrideOverlay({ groupId: DRAW_GROUP, mode: magnet ? "weak_magnet" : "normal" }); }, [magnet]);
  const pending = useRef<string | null>(null);
  const pickTool = (next: DrawTool | null) => {
    const c = chart.current;
    if (!c) return;
    if (tool && pending.current) c.removeOverlay({ id: pending.current });
    pending.current = next ? (c.createOverlay(overlay(next)) as string | null) : null;
    setTool(next);
  };
  const removeSelected = () => {
    if (!selected) return;
    chart.current?.removeOverlay({ id: selected });
    setSelected(null);
    save();
  };
  const clearDrawings = () => {
    chart.current?.removeOverlay({ groupId: DRAW_GROUP });
    pending.current = null;
    setTool(null);
    setSelected(null);
    save();
  };
  useEffect(() => {
    if (!selected && !tool) return;
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input,textarea,select,[contenteditable]")) return;
      if (e.key === "Escape" && tool) { e.preventDefault(); pickTool(null); }
      if ((e.key === "Delete" || e.key === "Backspace") && selected) { e.preventDefault(); removeSelected(); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  // A finger moving up or down scrolls the page, sideways it moves the chart. Otherwise a phone gets stuck on the chart.
  // On the price scale it stretches the chart, and a stretched chart moves every way until "Auto" is pressed.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let at: { x: number; y: number } | null = null;
    let vertical: boolean | null = null;
    let free = false;
    let held = false; // a resting finger brought up the crosshair: it follows the finger every way
    let hold: ReturnType<typeof setTimeout> | undefined;
    // the library says nothing when the crosshair goes away
    const gone = () => { setHoverBar(null); hoverRef.current = null; setAsciiHover(null); };
    const start = (e: TouchEvent) => {
      gone();
      at = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null;
      vertical = null;
      held = false;
      clearTimeout(hold);
      if (at && !toolRef.current) hold = setTimeout(() => { held = vertical === null; }, HOLD_MS);
      const axis = priceAxis();
      free = Boolean(at && ((e.target as HTMLElement).closest?.(".ch-axis") || (axis && !autoScaled(axis))));
    };
    const move = (e: TouchEvent) => {
      if (held) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (!at || free || toolRef.current || e.touches.length !== 1) return;
      const dx = Math.abs(e.touches[0]!.clientX - at.x), dy = Math.abs(e.touches[0]!.clientY - at.y);
      if (vertical === null && Math.max(dx, dy) > 3) vertical = dy > dx;
      if (vertical !== false) e.stopPropagation();
    };
    el.addEventListener("touchstart", start, { capture: true, passive: true });
    const stop = () => clearTimeout(hold);
    // a double click on the price scale fits the prices again, like the Auto button
    const fit = (e: MouseEvent) => { if ((e.target as HTMLElement).closest?.(".ch-axis")) resetScale(); };
    el.addEventListener("touchmove", move, { capture: true, passive: false });
    el.addEventListener("touchend", stop, { capture: true, passive: true });
    el.addEventListener("touchcancel", stop, { capture: true, passive: true });
    el.addEventListener("dblclick", fit);
    el.addEventListener("mouseleave", gone);
    return () => {
      el.removeEventListener("touchstart", start, { capture: true });
      stop();
      el.removeEventListener("touchmove", move, { capture: true });
      el.removeEventListener("touchend", stop, { capture: true });
      el.removeEventListener("touchcancel", stop, { capture: true });
      el.removeEventListener("dblclick", fit);
      el.removeEventListener("mouseleave", gone);
    };
  }, []);

  useEffect(() => {
    const hide = theme !== "default";
    const up = hide ? CLEAR : GREEN, down = hide ? CLEAR : RED;
    chart.current?.setStyles({
      grid: { horizontal: { show: !hide } },
      candle: {
        type: hide ? "candle_solid" : type,
        area: { lineColor: "#f4f4f5", lineSize: 1.5, value: "close", smooth: false, backgroundColor: [{ offset: 0, color: "rgba(244,244,245,.14)" }, { offset: 1, color: "rgba(244,244,245,0)" }], point: { show: false } },
        bar: { upColor: up, downColor: down, noChangeColor: up, upBorderColor: up, downBorderColor: down, noChangeBorderColor: up, upWickColor: up, downWickColor: down, noChangeWickColor: up },
        priceMark: { last: { line: { show: !hide } } },
      },
    });
    if (theme !== "ascii") {
      hoverRef.current = null;
      setAsciiHover(null);
    }
  }, [theme, type, chartEpoch]);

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
    <div className={`chart-shell${drawing ? " drawing" : ""}${tool ? " tool-on" : ""}${stretched ? " stretched" : ""}`}>
    {theme === "default" && <ChartRail tool={tool} onTool={pickTool} selected={selected !== null} any={drawings > 0} onDelete={removeSelected} onClear={clearDrawings} />}
    <div className="chart-wrap" style={{ position: "relative" }} data-chart-theme={theme}>
      <div ref={host} className="chart-host" data-testid="price-chart" />
      <span ref={clock} className="ch-clock" aria-hidden data-testid="chart-clock" />
      {away && <button type="button" className="ch-now" aria-label="Go to the newest bar" title="Go to the newest bar" data-testid="chart-now" onClick={() => chart.current?.scrollToRealTime(200)}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 4l4 4-4 4M8.500 4l4 4-4 4" /></svg></button>}
      {stretched && <button type="button" className="ch-auto" title="Fit the prices to the screen again" data-testid="chart-auto" onClick={resetScale}>Auto</button>}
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
    </div>
  );
}

/** False once the scale was dragged by hand. The library has no public name for it. */
const autoScaled = (axis: YAxis): boolean => (axis as unknown as { getAutoCalcTickFlag?: () => boolean }).getAutoCalcTickFlag?.() ?? true;

const yAt = (axis: YAxis, value: number): number | null => {
  const y = axis.convertToPixel(value);
  return Number.isFinite(y) ? y : null;
};
