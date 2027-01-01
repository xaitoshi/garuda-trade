import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ECHO_MAX_BARS,
  ECHO_MIN_BARS,
  chronologicalMatchOrder,
  clampEchoIndex,
  clampWindow,
  defaultWindow,
  echoHeadline,
  findEchoes,
  formatEchoSpan,
  formatMatchScore,
  formatSignedPct,
  topEchoes,
  type EchoBar,
  type EchoMatch,
} from "../lib/echoes";
import {
  ASCII_BONE,
  ASCII_FONT,
  ASCII_ORANGE,
  ASCII_ORANGE_BRIGHT,
  plotBrailleXY,
  plotGrid,
  selectFrameGrid,
  selectFrameMetrics,
  type AsciiGrid,
} from "../lib/echoesAscii";
import {
  axisLabelGutter,
  echoEase,
  echoOverlaySeries,
  echoSeriesDomain,
  echoYScale,
  lerpSeries,
  overlayDomainValues,
  sampleSeriesAt,
  scrubberBarHeight,
  stippleHash,
} from "../lib/echoesChart";

const ORANGE = ASCII_ORANGE;
const GREEN = "#3ce362";
const RED = "#ff4953";
const BONE = ASCII_BONE;
const MUTED = "#9a9ca6";
const TOP_N = 8;
const TRANSITION_MS = 280;

type DragKind = "move" | "left" | "right";

function edgeHitSlop() {
  if (typeof window === "undefined") return 8;
  return window.matchMedia("(pointer: coarse)").matches || window.innerWidth <= 820 ? 24 : 8;
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

function shortDate(label: string) {
  return label.replace(/, \d{4}$/, "");
}

function seriesPoints(series: readonly number[], xOf: (i: number) => number, yOf: (v: number) => number) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < series.length; i++) {
    xs.push(xOf(i));
    ys.push(yOf(series[i]!));
  }
  return { xs, ys };
}

function paintStippleBand(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  yAt: (x: number) => { top: number; bot: number },
  color: string,
  density: number,
  fade = false,
  alpha = fade ? 0.34 : 0.86,
) {
  const left = Math.floor(Math.min(x0, x1));
  const right = Math.ceil(Math.max(x0, x1));
  ctx.fillStyle = color;
  for (let x = left; x <= right; x += 2) {
    const { top, bot } = yAt(x);
    const y0 = Math.floor(Math.min(top, bot));
    const y1 = Math.ceil(Math.max(top, bot));
    const span = Math.max(1, y1 - y0);
    for (let y = y0; y <= y1; y += 2) {
      const fadeT = fade ? 1 - (y - y0) / span : 1;
      if (stippleHash(x, y) > density * (0.35 + 0.65 * fadeT)) continue;
      ctx.globalAlpha = fade ? alpha * (0.45 + 0.55 * fadeT) : alpha;
      ctx.fillRect(x, y, 1.15, 1.15);
    }
  }
  ctx.globalAlpha = 1;
}

function paintDots(ctx: CanvasRenderingContext2D, xs: number[], ys: number[], color: string, radius: number) {
  ctx.fillStyle = color;
  for (let i = 0; i < xs.length; i++) {
    ctx.beginPath();
    ctx.arc(xs[i]!, ys[i]!, radius, 0, Math.PI * 2);
    ctx.fill();
  }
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
  const n = candles.length;
  const [win, setWin] = useState(() => defaultWindow(n));
  const [echoIndex, setEchoIndex] = useState(0);
  const windowRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const windowStageRef = useRef<HTMLDivElement>(null);
  const overlayStageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: DragKind; startX: number; start: number; end: number } | null>(null);
  const shown = useRef<{ matched: number[]; forward: number[] }>({ matched: [], forward: [] });
  const anim = useRef<number | null>(null);

  useEffect(() => {
    setWin(defaultWindow(candles.length));
    setEchoIndex(0);
  }, [symbol, timeframe, candles.length]);

  const search = useMemo(() => findEchoes(candles, win.startIdx, win.endIdx), [candles, win.startIdx, win.endIdx]);
  const selected = search.matches[clampEchoIndex(echoIndex, search.matches.length)];
  const chrono = useMemo(() => chronologicalMatchOrder(search.matches), [search.matches]);
  const leaders = useMemo(() => topEchoes(search.matches, TOP_N), [search.matches]);

  useEffect(() => {
    setEchoIndex((i) => clampEchoIndex(i, search.matches.length));
  }, [search.matches.length, win.startIdx, win.endIdx]);

  const close = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (!search.matches.length) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const order = chrono;
        const pos = Math.max(0, order.indexOf(echoIndex));
        const next = e.key === "ArrowRight" ? Math.min(order.length - 1, pos + 1) : Math.max(0, pos - 1);
        setEchoIndex(order[next] ?? 0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chrono, close, echoIndex, search.matches.length]);

  const windowLayout = useCallback(() => {
    const canvas = windowRef.current;
    const stage = windowStageRef.current;
    if (!canvas || !stage || n < 2) return null;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const padL = 10;
    const padR = 10;
    const padT = 10;
    const padB = 8;
    const plotW = Math.max(1, w - padL - padR);
    const len = Math.max(1, win.endIdx - win.startIdx + 1);
    const padBars = Math.max(36, len);
    let visStart = Math.max(0, win.startIdx - padBars);
    let visEnd = Math.min(n - 1, win.endIdx + Math.max(8, Math.floor(padBars / 3)));
    if (visEnd - visStart < 80) visStart = Math.max(0, visEnd - 80);
    const visN = Math.max(2, visEnd - visStart + 1);
    const xOf = (i: number) => padL + ((i - visStart) / (visN - 1)) * plotW;
    const closes = candles.slice(visStart, visEnd + 1).map((c) => c.close);
    const yOf = echoYScale(closes, h - padT - padB, 6);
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
    };
  }, [candles, n, win.endIdx, win.startIdx]);

  const paintWindow = useCallback(() => {
    const canvas = windowRef.current;
    const L = windowLayout();
    if (!canvas || !L) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(L.w * dpr));
    canvas.height = Math.max(1, Math.floor(L.h * dpr));
    canvas.style.width = `${L.w}px`;
    canvas.style.height = `${L.h}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#07080a";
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
    drawLine(ctx, leftXs, leftYs, "#ffffff44", 1.1);
    drawLine(ctx, rightXs, rightYs, "#ffffff44", 1.1);

    const x0 = L.xOf(win.startIdx);
    const x1 = L.xOf(win.endIdx);
    const frameTop = 6;
    const frameBot = L.h - 6;
    ctx.fillStyle = "#ff5a1f18";
    ctx.fillRect(x0, frameTop, Math.max(2, x1 - x0), frameBot - frameTop);
    const size = L.w < 420 ? 8 : 10;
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

    const many = search.matches.length > 18;
    search.matches.forEach((m) => {
      if (m.endIdx < L.visStart || m.startIdx > L.visEnd) return;
      const a = Math.max(m.startIdx, L.visStart);
      const b = Math.min(m.endIdx, L.visEnd);
      const step = many ? Math.max(2, Math.floor((b - a) / 4)) : Math.max(1, Math.floor((b - a) / 8));
      for (let i = a; i <= b; i += step) {
        ctx.beginPath();
        ctx.fillStyle = "#3ce362aa";
        ctx.arc(L.xOf(i), L.yOf(i), many ? 1.6 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }, [search.matches, win.endIdx, win.startIdx, windowLayout]);

  const paintOverlay = useCallback(
    (matched: readonly number[], forward: readonly number[]) => {
      const canvas = overlayRef.current;
      const stage = overlayStageRef.current;
      if (!canvas || !stage) return;
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = "#050506";
      ctx.fillRect(0, 0, w, h);
      if (w < 24 || h < 24) return;

      const reference = search.reference;
      const echo = echoOverlaySeries(matched, forward);
      const domain = overlayDomainValues(reference, matched, forward);
      const { lo, hi } = echoSeriesDomain(domain);
      const digits = hi - lo < 8 ? 1 : 0;
      const tickValues = [hi, 0, lo].filter((v, i, arr) => arr.findIndex((x) => Math.abs(x - v) < 0.05) === i);
      const tickLabels = tickValues.map((v) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`);
      ctx.font = `10px Inter, sans-serif`;
      const labelW = Math.max(0, ...tickLabels.map((label) => ctx.measureText(label).width));
      const padL = axisLabelGutter(labelW, w < 420 ? 40 : 46);
      const padR = 12;
      const padT = 18;
      const padB = 14;
      const plotW = Math.max(1, w - padL - padR);
      const plotH = Math.max(1, h - padT - padB);
      const total = Math.max(2, Math.max(reference.length, echo.length, 2));
      const xOf = (i: number) => padL + (i / (total - 1)) * plotW;
      const yScale = echoYScale(domain, plotH, 6);
      const yOf = (v: number) => padT + yScale(v);
      const nowIdx = Math.max(0, reference.length - 1);
      const nowX = xOf(nowIdx);

      ctx.strokeStyle = "#ffffff10";
      ctx.lineWidth = 1;
      for (let g = 0; g < 4; g++) {
        const y = padT + (g / 3) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
      }

      ctx.fillStyle = MUTED;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      let lastTickY = -Infinity;
      for (let i = 0; i < tickValues.length; i++) {
        const y = Math.max(8, Math.min(h - 8, yOf(tickValues[i]!)));
        if (Math.abs(y - lastTickY) < 14) continue;
        ctx.fillText(tickLabels[i]!, padL - 8, y);
        lastTickY = y;
      }

      if (reference.length >= 2) {
        paintStippleBand(
          ctx,
          xOf(0),
          nowX,
          (x) => {
            const t = ((x - padL) / plotW) * (total - 1);
            return { top: yOf(sampleSeriesAt(reference, t)), bot: padT + plotH };
          },
          "#b7b3aa",
          0.34,
          true,
          0.28,
        );
      }

      if (reference.length >= 2 && matched.length >= 2) {
        paintStippleBand(
          ctx,
          xOf(0),
          nowX,
          (x) => {
            const t = ((x - padL) / plotW) * (total - 1);
            return { top: yOf(sampleSeriesAt(reference, t)), bot: yOf(sampleSeriesAt(matched, t)) };
          },
          RED,
          0.88,
          false,
          0.92,
        );
      }

      const cur = seriesPoints(reference, xOf, yOf);
      drawLine(ctx, cur.xs, cur.ys, ORANGE, 1.7);
      paintDots(ctx, cur.xs, cur.ys, ORANGE, w < 420 ? 1.15 : 1.35);

      if (matched.length >= 2) {
        const echoPts = seriesPoints(matched, xOf, yOf);
        drawLine(ctx, echoPts.xs, echoPts.ys, BONE, 1.55);
        paintDots(ctx, echoPts.xs, echoPts.ys, BONE, w < 420 ? 1.05 : 1.25);
      }

      if (forward.length && matched.length) {
        const fwd = [matched[matched.length - 1]!, ...forward];
        const xs: number[] = [];
        const ys: number[] = [];
        for (let i = 0; i < fwd.length; i++) {
          xs.push(xOf(nowIdx + i));
          ys.push(yOf(fwd[i]!));
        }
        const up = (selected?.forwardReturn ?? 0) >= 0;
        const color = up ? GREEN : RED;
        ctx.setLineDash([4, 3]);
        drawLine(ctx, xs, ys, color, 1.7);
        ctx.setLineDash([]);
        paintDots(ctx, xs, ys, color, w < 420 ? 1.15 : 1.35);
      }

      ctx.strokeStyle = "#ffffff55";
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(nowX, padT);
      ctx.lineTo(nowX, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `10px Inter, sans-serif`;
      ctx.fillStyle = BONE;
      ctx.textAlign = nowX > w - 48 ? "right" : "left";
      ctx.textBaseline = "top";
      ctx.fillText("Now", nowX + (nowX > w - 48 ? -6 : 6), padT + 2);

    },
    [search.reference, selected?.forwardReturn],
  );

  const runTransition = useCallback(
    (target: EchoMatch | undefined) => {
      if (anim.current) cancelAnimationFrame(anim.current);
      const nextMatched = target?.matched ?? [];
      const nextForward = target?.forward ?? [];
      if (instant || prefersReducedMotion() || !shown.current.matched.length) {
        shown.current = { matched: nextMatched, forward: nextForward };
        paintOverlay(nextMatched, nextForward);
        return;
      }
      const from = shown.current;
      const t0 = performance.now();
      const tick = (now: number) => {
        const t = echoEase((now - t0) / TRANSITION_MS);
        const matched = lerpSeries(from.matched, nextMatched, t);
        const forward = lerpSeries(from.forward, nextForward, t);
        shown.current = { matched, forward };
        paintOverlay(matched, forward);
        if (t < 1) anim.current = requestAnimationFrame(tick);
        else {
          shown.current = { matched: nextMatched, forward: nextForward };
          anim.current = null;
        }
      };
      anim.current = requestAnimationFrame(tick);
    },
    [instant, paintOverlay],
  );

  useEffect(() => {
    paintWindow();
    const stage = windowStageRef.current;
    const onResize = () => {
      paintWindow();
      paintOverlay(shown.current.matched, shown.current.forward);
    };
    window.addEventListener("resize", onResize);
    const ro = stage ? new ResizeObserver(onResize) : null;
    if (stage && ro) ro.observe(stage);
    const overlay = overlayStageRef.current;
    const ro2 = overlay ? new ResizeObserver(onResize) : null;
    if (overlay && ro2) ro2.observe(overlay);
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      ro2?.disconnect();
    };
  }, [paintOverlay, paintWindow]);

  useEffect(() => {
    runTransition(selected);
    return () => {
      if (anim.current) cancelAnimationFrame(anim.current);
    };
  }, [runTransition, selected]);

  const idxFromX = (clientX: number) => {
    const canvas = windowRef.current;
    const L = windowLayout();
    if (!canvas || !L || n < 2) return 0;
    const r = canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const t = (x - L.padL) / Math.max(1, L.w - L.padL - 10);
    return Math.max(0, Math.min(n - 1, Math.round(L.visStart + t * (L.visEnd - L.visStart))));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const i = idxFromX(e.clientX);
    const L = windowLayout();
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
    if (!d) return;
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

  const pickFromScrubber = (clientX: number, el: HTMLElement) => {
    if (!chrono.length) return;
    const r = el.getBoundingClientRect();
    const t = Math.max(0, Math.min(0.999, (clientX - r.left) / Math.max(1, r.width)));
    const slot = Math.min(chrono.length - 1, Math.floor(t * chrono.length));
    setEchoIndex(chrono[slot] ?? 0);
  };

  const stats = search.summary;
  const headline = echoHeadline(stats);
  const medianLabel = formatSignedPct(stats.median);
  const rangeLabel = `${formatSignedPct(stats.rangeMin, 0)} to ${formatSignedPct(stats.rangeMax, 0)}`;
  const sims = search.matches.map((m) => m.similarity);
  const minSim = sims.length ? Math.min(...sims) : 0;
  const maxSim = sims.length ? Math.max(...sims) : 1;
  const maxAbsFwd = Math.max(1e-6, ...leaders.map((x) => Math.abs(x.match.forwardReturn)));
  const score = selected ? formatMatchScore(selected.similarity) : "—";
  const fwd = selected ? formatSignedPct(selected.forwardReturn) : "—";
  const fwdUp = (selected?.forwardReturn ?? 0) >= 0;

  return (
    <div className="echoes" data-testid="echoes-overlay" data-phase="compare" data-echo-index={echoIndex} role="dialog" aria-label="Garuda Echoes">
      <div className="echoes-hd">
        <div>
          <h2>Echoes</h2>
          <p>
            <span className="echoes-sub-wide">
              {symbol} · {timeframe} · {historySpan || formatEchoSpan(n, candles[0]?.time)} · drag the window ({ECHO_MIN_BARS}–{ECHO_MAX_BARS} bars)
            </span>
            <span className="echoes-sub-narrow">
              {symbol} · {timeframe} · drag window
            </span>
          </p>
        </div>
        <div className="echoes-actions">
          <button type="button" data-testid="echoes-close" onClick={close}>
            Close
          </button>
        </div>
      </div>

      {n < ECHO_MIN_BARS + 8 ? (
        <div className="echoes-empty">Need more history to match this chart.</div>
      ) : (
        <div className="echoes-body">
          <div className="echoes-hero">
            <div className="echoes-hero-l">
              <h3 className="echoes-headline" data-testid="echoes-headline">
                {headline}
              </h3>
              <p className="echoes-quiet" data-testid="echoes-stat-rose">
                <span data-testid="echoes-stat-median">
                  Median <b className={stats.median >= 0 ? "up" : "dn"}>{medianLabel}</b>
                </span>
                <span data-testid="echoes-stat-range">
                  Range <b>{rangeLabel}</b>
                </span>
              </p>
            </div>
            <div className="echoes-hero-r">
              <div className="echoes-metric" data-testid="echoes-match-score">
                <small>Match</small>
                <b>{score}</b>
              </div>
              <div className="echoes-metric" data-testid="echoes-forward">
                <small>Next</small>
                <b className={selected ? (fwdUp ? "up" : "dn") : undefined}>{fwd}</b>
              </div>
            </div>
          </div>

          <div className="echoes-window" ref={windowStageRef}>
            <canvas
              ref={windowRef}
              className="echoes-canvas"
              data-testid="echoes-chart"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            />
          </div>

          <div className="echoes-plot" ref={overlayStageRef}>
            <canvas ref={overlayRef} className="echoes-canvas" data-testid="echoes-overlay-chart" />
          </div>
          <div className="echoes-legend">
            <span>
              <i style={{ background: ORANGE }} />
              Current window
            </span>
            <span>
              <i style={{ background: BONE }} />
              Selected echo
            </span>
            <span>
              <i className="stipple" />
              Where they differ
            </span>
          </div>

          <div
            className="echoes-scrub"
            data-testid="echoes-scrubber"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              pickFromScrubber(e.clientX, e.currentTarget);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) pickFromScrubber(e.clientX, e.currentTarget);
            }}
          >
            {chrono.map((idx) => {
              const m = search.matches[idx]!;
              const h = scrubberBarHeight(m.similarity, minSim, maxSim);
              const best = idx === 0;
              const on = idx === echoIndex;
              return (
                <button
                  key={`${m.startIdx}-${m.endIdx}`}
                  type="button"
                  className={`echoes-scrub-bar${on ? " on" : ""}${best ? " best" : ""}`}
                  style={{ height: `${Math.round(h * 100)}%` }}
                  aria-label={`Echo ${m.startDate}, match ${formatMatchScore(m.similarity)}`}
                  aria-pressed={on}
                  data-testid={`echoes-scrub-${idx}`}
                  onClick={() => setEchoIndex(idx)}
                />
              );
            })}
          </div>
          <div className="echoes-scrub-meta">
            <span>{search.matches[chrono[0]!]?.startDate ? shortDate(search.matches[chrono[0]!]!.startDate) : "Oldest"}</span>
            <span>{selected ? `${shortDate(selected.startDate)} · ${formatMatchScore(selected.similarity)}` : "No match"}</span>
            <span>{search.matches[chrono[chrono.length - 1]!]?.startDate ? shortDate(search.matches[chrono[chrono.length - 1]!]!.startDate) : "Newest"}</span>
          </div>

          <div className="echoes-leaders" data-testid="echoes-top-matches">
            {leaders.map(({ match, index }) => {
              const up = match.forwardReturn >= 0;
              const mag = Math.max(0.12, Math.abs(match.forwardReturn) / maxAbsFwd);
              return (
                <button
                  key={`${match.startIdx}-${match.endIdx}`}
                  type="button"
                  className={`echoes-leader${index === echoIndex ? " on" : ""}`}
                  data-testid={`echoes-top-${index}`}
                  onClick={() => setEchoIndex(index)}
                >
                  <small>{shortDate(match.startDate)}</small>
                  <span className="echoes-leader-track">
                    <i className={up ? "up" : "dn"} style={{ height: `${Math.round(mag * 100)}%` }} />
                  </span>
                  <b className={up ? "up" : "dn"}>{formatSignedPct(match.forwardReturn)}</b>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
