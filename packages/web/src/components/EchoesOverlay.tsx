import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ECHO_MAX_BARS,
  ECHO_MIN_BARS,
  ECHOES_UI_CLOSED,
  clampWindow,
  defaultWindow,
  echoesUi,
  findEchoes,
  formatEchoSpan,
  formatSignedPct,
  type EchoBar,
  type EchoMatch,
  type EchoesUiState,
} from "../lib/echoes";
import {
  ASCII_ORANGE,
  ASCII_ORANGE_BRIGHT,
  ASCII_BONE,
  ASCII_EMBER,
  ASCII_FONT,
  ASCII_GREEN,
  BOX,
  fitAsciiGrid,
  mirrorGrid,
  plotBrailleXY,
  plotGrid,
  selectFrameGrid,
  selectFrameMetrics,
  sparkGrid,
  type AsciiGrid,
} from "../lib/echoesAscii";
import { echoYScale } from "../lib/echoesChart";

const ORANGE = ASCII_ORANGE;
const GREEN = ASCII_GREEN;
const EMBER = ASCII_EMBER;
const BONE = ASCII_BONE;

type DragKind = "move" | "left" | "right";

function edgeHitSlop() {
  if (typeof window === "undefined") return 8;
  return window.matchMedia("(pointer: coarse)").matches || window.innerWidth <= 820 ? 24 : 8;
}

function measureAscii(ctx: CanvasRenderingContext2D, size: number) {
  ctx.font = `${size}px ${ASCII_FONT}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const cellW = Math.max(6, ctx.measureText("M").width);
  const cellH = Math.max(size + 1, Math.ceil(size * 1.18));
  return { cellW, cellH };
}

function drawAsciiGrid(ctx: CanvasRenderingContext2D, grid: AsciiGrid, x: number, y: number, cellW: number, cellH: number) {
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r]!;
    for (let c = 0; c < row.length; c++) {
      const cell = row[c]!;
      if (!cell.ch || cell.ch === " ") continue;
      ctx.fillStyle = cell.color;
      ctx.fillText(cell.ch, x + c * cellW, y + r * cellH);
    }
  }
}

function drawLine(ctx: CanvasRenderingContext2D, xs: number[], ys: number[], color: string, width = 1.6) {
  if (xs.length < 2) return;
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.moveTo(xs[0]!, ys[0]!);
  for (let i = 1; i < xs.length; i++) ctx.lineTo(xs[i]!, ys[i]!);
  ctx.stroke();
}

function paintSpark(canvas: HTMLCanvasElement, series: number[], color: string, splitAt?: number, fwdColor?: string) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 240;
  const h = canvas.clientHeight || 90;
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (series.length < 2 || w < 8 || h < 8) return;
  const size = w < 220 ? 9 : 11;
  const { cellW, cellH } = measureAscii(ctx, size);
  const { cols, rows } = fitAsciiGrid(w - 4, h - 2, cellW, cellH);
  const grid = sparkGrid(series, cols, rows, { color, splitAt, fwdColor });
  drawAsciiGrid(ctx, grid, 2, 1, cellW, cellH);
}

export function EchoesOverlay({
  candles,
  symbol,
  timeframe,
  historySpan,
  onClose,
  instant = false,
}: {
  candles: EchoBar[];
  symbol: string;
  timeframe: string;
  historySpan?: string;
  onClose: () => void;
  instant?: boolean;
}) {
  const [ui, setUi] = useState<EchoesUiState>(() => echoesUi(ECHOES_UI_CLOSED, { type: "open" }));
  const n = candles.length;
  const [win, setWin] = useState(() => defaultWindow(n));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const flyRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: DragKind; startX: number; start: number; end: number } | null>(null);
  const hoverEcho = useRef<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    setWin(defaultWindow(candles.length));
    setUi(echoesUi(ECHOES_UI_CLOSED, { type: "open" }));
  }, [symbol, timeframe, candles.length]);

  const search = useMemo(() => findEchoes(candles, win.startIdx, win.endIdx), [candles, win.startIdx, win.endIdx]);

  const close = useCallback(() => {
    setUi(ECHOES_UI_CLOSED);
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setUi((s) => {
        const next = echoesUi(s, { type: "back" });
        if (!next.open) onClose();
        return next;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const layout = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage || n < 2) return null;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const padL = 10;
    const padR = 10;
    const padT = 52;
    const padB = 16;
    const plotW = Math.max(1, w - padL - padR);
    const len = Math.max(1, win.endIdx - win.startIdx + 1);
    const padBars = Math.max(36, len);
    let visStart = Math.max(0, win.startIdx - padBars);
    let visEnd = Math.min(n - 1, win.endIdx + Math.max(8, Math.floor(padBars / 3)));
    if (visEnd - visStart < 80) visStart = Math.max(0, visEnd - 80);
    const visN = Math.max(2, visEnd - visStart + 1);
    const xOf = (i: number) => padL + ((i - visStart) / (visN - 1)) * plotW;
    const closes = candles.slice(visStart, visEnd + 1).map((c) => c.close);
    const yOf = echoYScale(closes, h - padT - padB, 8);
    return {
      w,
      h,
      padL,
      padT,
      padB,
      visStart,
      visEnd,
      xOf,
      yOf: (i: number) => padT + yOf(candles[i]!.close),
      closes,
    };
  }, [candles, n, win.endIdx, win.startIdx]);

  const paintSelect = useCallback(() => {
    const canvas = canvasRef.current;
    const L = layout();
    if (!canvas || !L) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(L.w * dpr));
    canvas.height = Math.max(1, Math.floor(L.h * dpr));
    canvas.style.width = `${L.w}px`;
    canvas.style.height = `${L.h}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0a0b0d";
    ctx.fillRect(0, 0, L.w, L.h);
    const leftXs: number[] = [];
    const leftYs: number[] = [];
    for (let i = L.visStart; i <= win.startIdx; i++) {
      leftXs.push(L.xOf(i));
      leftYs.push(L.yOf(i));
    }
    const rightXs: number[] = [];
    const rightYs: number[] = [];
    for (let i = win.endIdx; i <= L.visEnd; i++) {
      rightXs.push(L.xOf(i));
      rightYs.push(L.yOf(i));
    }
    drawLine(ctx, leftXs, leftYs, "#ffffff55", 1.2);
    drawLine(ctx, rightXs, rightYs, "#ffffff55", 1.2);

    // Full-history strip so match clusters stay visible at their historical dates.
    const stripTop = 8;
    const stripH = 28;
    const stripPad = 10;
    const stripW = L.w - stripPad * 2;
    const allCloses = candles.map((c) => c.close);
    const stripY = echoYScale(allCloses, stripH, 3);
    ctx.fillStyle = "#00000066";
    ctx.fillRect(stripPad, stripTop, stripW, stripH);
    const sx = (i: number) => stripPad + (i / Math.max(1, n - 1)) * stripW;
    drawLine(
      ctx,
      candles.map((_, i) => sx(i)),
      candles.map((c) => stripTop + stripY(c.close)),
      "#ffffff44",
      1,
    );
    const sel0 = sx(win.startIdx);
    const sel1 = sx(win.endIdx);
    ctx.font = `10px ${ASCII_FONT}`;
    ctx.fillStyle = ORANGE;
    ctx.textBaseline = "middle";
    ctx.fillText(BOX.ltee, sel0 - 6, stripTop + stripH / 2);
    ctx.fillText(BOX.rtee, sel1 + 1, stripTop + stripH / 2);
    ctx.strokeStyle = ORANGE;
    ctx.setLineDash([2, 3]);
    ctx.strokeRect(sel0, stripTop, Math.max(2, sel1 - sel0), stripH);
    ctx.setLineDash([]);
    const many = search.matches.length > 18;
    search.matches.forEach((m) => {
      const mid = Math.floor((m.startIdx + m.endIdx) / 2);
      ctx.beginPath();
      ctx.fillStyle = GREEN;
      ctx.shadowColor = GREEN;
      ctx.shadowBlur = many ? 0 : 8;
      ctx.arc(sx(mid), stripTop + stripH / 2, many ? 2.1 : 3, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.shadowBlur = 0;

    const x0 = L.xOf(win.startIdx);
    const x1 = L.xOf(win.endIdx);
    const frameTop = L.padT - 8;
    const frameBot = L.h - L.padB + 4;
    ctx.fillStyle = "#ff5a1f18";
    ctx.fillRect(x0, frameTop, Math.max(2, x1 - x0), frameBot - frameTop);
    const size = L.w < 420 ? 9 : 11;
    const { cellW, cellH } = measureAscii(ctx, size);
    const metrics = selectFrameMetrics(x0, x1, frameTop, frameBot, cellW, cellH);
    const bars = win.endIdx - win.startIdx + 1;
    const frame = selectFrameGrid(metrics.cols, metrics.rows, bars);
    const winW = Math.max(1, x1 - x0);
    const winH = Math.max(1, frameBot - frameTop);
    const lineCols = Math.max(2, Math.round(winW / cellW));
    const lineRows = Math.max(2, Math.round(winH / cellH));
    const winPts: { x: number; y: number }[] = [];
    for (let i = win.startIdx; i <= win.endIdx; i++) {
      winPts.push({ x: L.xOf(i) - x0, y: L.yOf(i) - frameTop });
    }
    const lineGrid = plotGrid(plotBrailleXY(winPts, winW, winH, lineCols, lineRows), ASCII_ORANGE_BRIGHT);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, L.w, L.h);
    ctx.clip();
    drawAsciiGrid(ctx, frame, metrics.left, metrics.top, cellW, cellH);
    drawAsciiGrid(ctx, lineGrid, x0, frameTop, winW / lineCols, winH / lineRows);
    ctx.restore();

    search.matches.forEach((m, idx) => {
      const active = hoverEcho.current === idx;
      if (m.endIdx < L.visStart || m.startIdx > L.visEnd) return;
      const a = Math.max(m.startIdx, L.visStart);
      const b = Math.min(m.endIdx, L.visEnd);
      if (!many) {
        ctx.fillStyle = active ? "#22c55e33" : "#22c55e18";
        ctx.fillRect(L.xOf(a), L.padT - 8, Math.max(2, L.xOf(b) - L.xOf(a)), L.h - L.padT - L.padB + 12);
      }
      const step = many ? Math.max(2, Math.floor((b - a) / 4)) : Math.max(1, Math.floor((b - a) / 8));
      for (let i = a; i <= b; i += step) {
        const x = L.xOf(i);
        const y = L.yOf(i);
        ctx.beginPath();
        ctx.fillStyle = active ? GREEN : "#22c55eaa";
        ctx.shadowColor = GREEN;
        ctx.shadowBlur = many ? 0 : active ? 12 : 7;
        ctx.arc(x, y, active ? 3.2 : many ? 1.8 : 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
    });
  }, [candles, layout, search.matches, win.endIdx, win.startIdx]);

  useEffect(() => {
    if (ui.phase !== "select") return;
    paintSelect();
    const stage = stageRef.current;
    const onResize = () => paintSelect();
    window.addEventListener("resize", onResize);
    const ro = stage ? new ResizeObserver(onResize) : null;
    if (stage && ro) ro.observe(stage);
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
    };
  }, [paintSelect, ui.phase]);

  const idxFromX = (clientX: number) => {
    const canvas = canvasRef.current;
    const L = layout();
    if (!canvas || !L || n < 2) return 0;
    const r = canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const t = (x - L.padL) / Math.max(1, L.w - L.padL - 10);
    return Math.max(0, Math.min(n - 1, Math.round(L.visStart + t * (L.visEnd - L.visStart))));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (ui.phase !== "select") return;
    e.preventDefault();
    const i = idxFromX(e.clientX);
    const L = layout();
    if (!L) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const x0 = L.xOf(win.startIdx);
    const x1 = L.xOf(win.endIdx);
    const slop = edgeHitSlop();
    let kind: DragKind = "move";
    const nearLeft = Math.abs(x - x0) <= slop;
    const nearRight = Math.abs(x - x1) <= slop;
    if (nearLeft && nearRight) kind = Math.abs(x - x0) <= Math.abs(x - x1) ? "left" : "right";
    else if (nearLeft) kind = "left";
    else if (nearRight) kind = "right";
    else if (i < win.startIdx || i > win.endIdx) {
      const len = win.endIdx - win.startIdx;
      const start = Math.max(0, Math.min(n - 1 - len, i - Math.floor(len / 2)));
      setWin(clampWindow(start, start + len, n));
      kind = "move";
    }
    drag.current = { kind, startX: e.clientX, start: win.startIdx, end: win.endIdx };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) {
      const i = idxFromX(e.clientX);
      const hit = search.matches.findIndex((m) => i >= m.startIdx && i <= m.endIdx);
      hoverEcho.current = hit >= 0 ? hit : null;
      paintSelect();
      return;
    }
    e.preventDefault();
    const i = idxFromX(e.clientX);
    if (d.kind === "left") setWin(clampWindow(i, d.end, n));
    else if (d.kind === "right") setWin(clampWindow(d.start, i, n));
    else {
      const delta = i - idxFromX(d.startX);
      let start = d.start + delta;
      let end = d.end + delta;
      if (start < 0) {
        end -= start;
        start = 0;
      }
      if (end > n - 1) {
        start -= end - (n - 1);
        end = n - 1;
      }
      setWin(clampWindow(start, end, n));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const runFly = useCallback(() => {
    if (instant) {
      setUi((s) => echoesUi(s, { type: "flyDone" }));
      return;
    }
    const canvas = flyRef.current;
    const stage = stageRef.current;
    const L = layout();
    if (!canvas || !stage || !L) {
      setUi((s) => echoesUi(s, { type: "flyDone" }));
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setUi((s) => echoesUi(s, { type: "flyDone" }));
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cols = 3;
    const rows = 2;
    const gap = 8;
    const cellW = (w - gap * (cols + 1)) / cols;
    const cellH = (h - gap * (rows + 1)) / rows;
    const targets = Array.from({ length: 6 }, (_, i) => ({
      x: gap + (i % cols) * (cellW + gap) + cellW / 2,
      y: gap + Math.floor(i / cols) * (cellH + gap) + cellH / 2,
    }));
    const particles: { x: number; y: number; tx: number; ty: number; c: string }[] = [];
    const pushCluster = (start: number, end: number, target: { x: number; y: number }, color: string) => {
      for (let i = start; i <= end; i += Math.max(1, Math.floor((end - start) / 10))) {
        const x = i < L.visStart || i > L.visEnd ? L.w * 0.5 : L.xOf(i);
        const y = i < L.visStart || i > L.visEnd ? L.h * 0.5 : L.yOf(i);
        particles.push({ x, y, tx: target.x + (Math.random() - 0.5) * 24, ty: target.y + (Math.random() - 0.5) * 16, c: color });
      }
    };
    pushCluster(win.startIdx, win.endIdx, targets[0]!, ORANGE);
    search.matches.slice(0, 5).forEach((m, i) => pushCluster(m.startIdx, m.endIdx, targets[i + 1] ?? targets[0]!, GREEN));
    const t0 = performance.now();
    const dur = 900;
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / dur);
      const e = 1 - (1 - t) ** 3;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = `rgba(10,11,13,${0.35 + 0.65 * e})`;
      ctx.fillRect(0, 0, w, h);
      for (const p of particles) {
        const x = p.x + (p.tx - p.x) * e;
        const y = p.y + (p.ty - p.y) * e;
        ctx.beginPath();
        ctx.fillStyle = p.c;
        ctx.shadowColor = p.c;
        ctx.shadowBlur = 10;
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      if (t < 1) requestAnimationFrame(tick);
      else setUi((s) => echoesUi(s, { type: "flyDone" }));
    };
    requestAnimationFrame(tick);
  }, [instant, layout, search.matches, win.endIdx, win.startIdx]);

  useEffect(() => {
    if (ui.phase === "fly") runFly();
  }, [runFly, ui.phase]);

  const stats = search.summary;
  const roseLabel = `${stats.roseAfter} of ${stats.of}`;
  const medianLabel = formatSignedPct(stats.median);
  const rangeLabel = `${formatSignedPct(stats.rangeMin, 0)} to ${formatSignedPct(stats.rangeMax, 0)}`;

  const primary =
    ui.phase === "select" ? (
      <button type="button" className="primary" data-testid="echoes-find" onClick={() => setUi((s) => echoesUi(s, { type: "find" }))} disabled={search.matches.length === 0}>
        Find the echoes
      </button>
    ) : ui.phase === "mirror" ? (
      <button type="button" className="primary" data-testid="echoes-all" onClick={() => setUi((s) => echoesUi(s, { type: "all" }))}>
        All echoes
      </button>
    ) : (
      <button type="button" className="primary" data-testid="echoes-back" onClick={() => setUi((s) => echoesUi(s, { type: "back" }))}>
        Back to chart
      </button>
    );

  return (
    <div className="echoes" data-testid="echoes-overlay" data-phase={ui.phase} role="dialog" aria-label="Garuda Echoes">
      <div className="echoes-hd">
        <div>
          <h2>Echoes</h2>
          <p>
            {ui.phase === "mirror"
              ? "Historical pattern analogs — not financial advice"
              : `${symbol} · ${timeframe} · ${historySpan || formatEchoSpan(n, candles[0]?.time)} · drag the window (${ECHO_MIN_BARS}–${ECHO_MAX_BARS} bars)`}
          </p>
        </div>
        <div className="echoes-actions">
          {primary}
          <button type="button" data-testid="echoes-close" onClick={close}>
            Close
          </button>
        </div>
      </div>
      <div className="echoes-stage" ref={stageRef}>
        {n < ECHO_MIN_BARS + 8 ? (
          <div className="echoes-empty">Need more history to match this chart.</div>
        ) : ui.phase === "select" ? (
          <>
            <canvas
              ref={canvasRef}
              className="echoes-canvas"
              data-testid="echoes-chart"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            />
            <div className="echoes-hint">{BOX.tl}{BOX.h} orange window · green matches {BOX.h}{BOX.tr}</div>
          </>
        ) : ui.phase === "fly" ? (
          <canvas ref={flyRef} className="echoes-canvas" data-testid="echoes-fly" />
        ) : ui.phase === "grid" ? (
          <EchoGrid
            reference={search.reference}
            matches={search.matches}
            hover={hover}
            onHover={setHover}
            onPick={(i) => setUi((s) => echoesUi(s, { type: "pick", index: i }))}
            windowLabel={`${formatDay(candles[win.startIdx]?.time)} – ${formatDay(candles[win.endIdx]?.time)}`}
          />
        ) : (
          <EchoMirror reference={search.reference} match={search.matches[ui.echoIndex ?? 0]} />
        )}
      </div>
      {ui.phase === "select" && (
        <div className="echoes-stats">
          <div className="echoes-stat" data-testid="echoes-stat-rose">
            <small>Rose after</small>
            <b>{roseLabel}</b>
          </div>
          <div className="echoes-stat" data-testid="echoes-stat-median">
            <small>Median</small>
            <b className={stats.median >= 0 ? "up" : "dn"}>{medianLabel}</b>
          </div>
          <div className="echoes-stat" data-testid="echoes-stat-range">
            <small>Range</small>
            <b>{rangeLabel}</b>
          </div>
        </div>
      )}
    </div>
  );
}

function formatDay(ts?: number) {
  if (!ts) return "—";
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" });
}

function formatCardRange(start: string, end: string) {
  const short = (s: string) => s.replace(/, \d{4}$/, "");
  return `${short(start)} – ${short(end)}`;
}

function EchoGrid({
  reference,
  matches,
  hover,
  onHover,
  onPick,
  windowLabel,
}: {
  reference: number[];
  matches: EchoMatch[];
  hover: number | null;
  onHover: (i: number | null) => void;
  onPick: (i: number) => void;
  windowLabel: string;
}) {
  const page = 11;
  const [shown, setShown] = useState(page);
  const visible = matches.slice(0, shown);
  return (
    <div className="echoes-grid-wrap" data-testid="echoes-grid">
      <div className="echoes-grid-pin">
        <div className="echoes-card ref" data-testid="echoes-card-ref">
          <header>
            <b>{BOX.tl}{BOX.h} YOUR WINDOW</b>
            <span>{BOX.tr}</span>
          </header>
          <Spark series={reference} color={ORANGE} />
          <span className="echoes-card-ft">{BOX.bl}{BOX.h} {windowLabel} {BOX.h}{BOX.br}</span>
        </div>
        <div className="echoes-grid-count" data-testid="echoes-match-count">
          {matches.length} echo{matches.length === 1 ? "" : "es"} found
        </div>
      </div>
      <div className="echoes-grid">
        {visible.map((m, i) => {
          const series = [...m.matched, ...m.forward];
          const up = m.forwardReturn >= 0;
          const lit = hover === i;
          return (
            <button
              key={`${m.startIdx}-${m.endIdx}`}
              type="button"
              className={`echoes-card${lit ? " on" : ""}`}
              data-testid={`echoes-card-${i}`}
              onMouseEnter={() => onHover(i)}
              onMouseLeave={() => onHover(null)}
              onClick={() => onPick(i)}
            >
              <header>
                <b>
                  {BOX.tl}{BOX.h} {formatCardRange(m.startDate, m.endDate)}
                </b>
                <span>{Math.round(m.similarity * 100)}% {BOX.tr}</span>
              </header>
              <Spark series={series} color={BONE} splitAt={m.matched.length - 1} fwdColor={up ? GREEN : EMBER} />
              <span className={`ret ${up ? "up" : "dn"}`}>
                {BOX.bl}{BOX.h} {formatSignedPct(m.forwardReturn)} {BOX.h}{BOX.br}
              </span>
            </button>
          );
        })}
      </div>
      {shown < matches.length && (
        <button type="button" className="echoes-more" data-testid="echoes-more" onClick={() => setShown((n) => n + page)}>
          Show more · {matches.length - shown} left
        </button>
      )}
    </div>
  );
}

function Spark({ series, color, splitAt, fwdColor }: { series: number[]; color: string; splitAt?: number; fwdColor?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const paint = () => paintSpark(canvas, series, color, splitAt, fwdColor);
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [series, color, splitAt, fwdColor]);
  return <canvas ref={ref} className="echoes-ascii-plot" />;
}

function EchoMirror({ reference, match }: { reference: number[]; match?: EchoMatch }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !match) return;
    const paint = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 640;
      const h = canvas.clientHeight || 280;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, w, h);
      const size = w < 420 ? 9 : 12;
      const { cellW, cellH } = measureAscii(ctx, size);
      const { cols, rows } = fitAsciiGrid(w - 8, h - 8, cellW, cellH);
      const grid = mirrorGrid(reference, match.matched, match.forward, cols, rows, {
        forwardUp: match.forwardReturn >= 0,
        similarity: match.similarity,
        forwardReturn: formatSignedPct(match.forwardReturn),
      });
      drawAsciiGrid(ctx, grid, 4, 4, cellW, cellH);
    };
    paint();
    window.addEventListener("resize", paint);
    const ro = new ResizeObserver(paint);
    ro.observe(canvas);
    return () => {
      window.removeEventListener("resize", paint);
      ro.disconnect();
    };
  }, [match, reference]);

  if (!match) return <div className="echoes-empty">No echo selected.</div>;
  return (
    <div className="echoes-mirror" data-testid="echoes-mirror">
      <canvas ref={ref} className="echoes-ascii-plot" />
      <div className="echoes-legend">
        <span>
          <i className="ascii" style={{ color: ORANGE }}>{BOX.h}{BOX.h}</i>
          YOUR WINDOW
        </span>
        <span>
          <i className="ascii" style={{ color: match.forwardReturn >= 0 ? GREEN : EMBER }}>{BOX.h}{BOX.h}</i>
          ECHO {match.startDate} – {match.endDate} · {Math.round(match.similarity * 100)}% · {formatSignedPct(match.forwardReturn)}
        </span>
      </div>
    </div>
  );
}
