import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ECHO_MAX_BARS,
  ECHO_MIN_BARS,
  ECHOES_UI_CLOSED,
  clampWindow,
  defaultWindow,
  echoesUi,
  findEchoes,
  formatSignedPct,
  type EchoBar,
  type EchoMatch,
  type EchoesUiState,
} from "../lib/echoes";

const BLUE = "#3b82f6";
const GREEN = "#22c55e";
const EMBER = "#ff5a1f";
const BONE = "#f4f1ea";
const MUTED = "#9a9ca6";

type DragKind = "move" | "left" | "right";

function yScale(values: number[], h: number, pad: number): (v: number) => number {
  let lo = Math.min(...values, 0);
  let hi = Math.max(...values, 0);
  if (hi - lo < 1e-6) {
    hi += 1;
    lo -= 1;
  }
  const span = hi - lo;
  return (v: number) => pad + ((hi - v) / span) * (h - pad * 2);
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
  if (series.length < 2) return;
  const yOf = yScale(series, h, 8);
  const xOf = (i: number) => 6 + (i / (series.length - 1)) * (w - 12);
  const xs = series.map((_, i) => xOf(i));
  const ys = series.map((v) => yOf(v));
  if (splitAt !== undefined && splitAt > 0 && splitAt < series.length - 1) {
    drawLine(ctx, xs.slice(0, splitAt + 1), ys.slice(0, splitAt + 1), color, 1.8);
    drawLine(ctx, xs.slice(splitAt), ys.slice(splitAt), fwdColor ?? GREEN, 1.8);
    ctx.strokeStyle = "#ffffff22";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xs[splitAt]!, 4);
    ctx.lineTo(xs[splitAt]!, h - 4);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    drawLine(ctx, xs, ys, color, 1.8);
  }
}

export function EchoesOverlay({
  candles,
  symbol,
  timeframe,
  onClose,
  instant = false,
}: {
  candles: EchoBar[];
  symbol: string;
  timeframe: string;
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
    const yOf = yScale(closes, h - padT - padB, 8);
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
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = L.visStart; i <= L.visEnd; i++) {
      xs.push(L.xOf(i));
      ys.push(L.yOf(i));
    }
    drawLine(ctx, xs, ys, "#ffffff55", 1.2);

    // Full-history strip so match clusters stay visible at their historical dates.
    const stripTop = 8;
    const stripH = 28;
    const stripPad = 10;
    const stripW = L.w - stripPad * 2;
    const allCloses = candles.map((c) => c.close);
    const stripY = yScale(allCloses, stripH, 3);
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
    ctx.strokeStyle = BLUE;
    ctx.strokeRect(sel0, stripTop, Math.max(2, sel1 - sel0), stripH);
    search.matches.forEach((m) => {
      const mid = Math.floor((m.startIdx + m.endIdx) / 2);
      ctx.beginPath();
      ctx.fillStyle = GREEN;
      ctx.shadowColor = GREEN;
      ctx.shadowBlur = 8;
      ctx.arc(sx(mid), stripTop + stripH / 2, 3, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.shadowBlur = 0;

    const x0 = L.xOf(win.startIdx);
    const x1 = L.xOf(win.endIdx);
    ctx.fillStyle = "#3b82f622";
    ctx.fillRect(x0, L.padT - 8, Math.max(2, x1 - x0), L.h - L.padT - L.padB + 12);
    ctx.strokeStyle = BLUE;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x0, L.padT - 8, Math.max(2, x1 - x0), L.h - L.padT - L.padB + 12);
    ctx.setLineDash([]);
    ctx.fillStyle = BLUE;
    ctx.fillRect(x0 - 3, L.h / 2 - 10, 6, 20);
    ctx.fillRect(x1 - 3, L.h / 2 - 10, 6, 20);

    search.matches.forEach((m, idx) => {
      const active = hoverEcho.current === idx;
      if (m.endIdx < L.visStart || m.startIdx > L.visEnd) return;
      const a = Math.max(m.startIdx, L.visStart);
      const b = Math.min(m.endIdx, L.visEnd);
      ctx.fillStyle = active ? "#22c55e33" : "#22c55e18";
      ctx.fillRect(L.xOf(a), L.padT - 8, Math.max(2, L.xOf(b) - L.xOf(a)), L.h - L.padT - L.padB + 12);
      for (let i = a; i <= b; i += Math.max(1, Math.floor((b - a) / 8))) {
        const x = L.xOf(i);
        const y = L.yOf(i);
        ctx.beginPath();
        ctx.fillStyle = active ? GREEN : "#22c55eaa";
        ctx.shadowColor = GREEN;
        ctx.shadowBlur = active ? 12 : 7;
        ctx.arc(x, y, active ? 3.2 : 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
    });
  }, [candles, layout, search.matches, win.endIdx, win.startIdx]);

  useEffect(() => {
    if (ui.phase !== "select") return;
    paintSelect();
    const onResize = () => paintSelect();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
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
    const i = idxFromX(e.clientX);
    const L = layout();
    if (!L) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const x0 = L.xOf(win.startIdx);
    const x1 = L.xOf(win.endIdx);
    let kind: DragKind = "move";
    if (Math.abs(x - x0) <= 8) kind = "left";
    else if (Math.abs(x - x1) <= 8) kind = "right";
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

  const onPointerUp = () => {
    drag.current = null;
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
    pushCluster(win.startIdx, win.endIdx, targets[0]!, BLUE);
    search.matches.forEach((m, i) => pushCluster(m.startIdx, m.endIdx, targets[i + 1] ?? targets[0]!, GREEN));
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
  const roseLabel = `${stats.roseAfter} of ${stats.of || 5}`;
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
              : `${symbol} · ${timeframe} · drag the dashed window (${ECHO_MIN_BARS}–${ECHO_MAX_BARS} bars)`}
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
            <div className="echoes-hint">Selected window in blue. Closest historical matches glow green.</div>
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
  return (
    <div className="echoes-grid" data-testid="echoes-grid">
      <div className="echoes-card ref" data-testid="echoes-card-ref">
        <header>
          <b>Your window</b>
          <span>{windowLabel}</span>
        </header>
        <Spark series={reference} color={BLUE} />
      </div>
      {matches.map((m, i) => {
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
                {m.startDate} – {m.endDate}
              </b>
              <span>{Math.round(m.similarity * 100)}%</span>
            </header>
            <Spark series={series} color={lit ? (up ? GREEN : EMBER) : BONE} splitAt={m.matched.length - 1} fwdColor={up ? GREEN : EMBER} />
            <span className={`ret ${up ? "up" : "dn"}`}>{formatSignedPct(m.forwardReturn)}</span>
          </button>
        );
      })}
    </div>
  );
}

function Spark({ series, color, splitAt, fwdColor }: { series: number[]; color: string; splitAt?: number; fwdColor?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) paintSpark(ref.current, series, color, splitAt, fwdColor);
  }, [series, color, splitAt, fwdColor]);
  return <canvas ref={ref} />;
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
      const echo = [...match.matched, ...match.forward];
      const yOf = yScale([...reference, ...echo, 0], h, 28);
      const mid = w * 0.5;
      const xRef = (i: number) => 24 + (i / Math.max(1, reference.length - 1)) * (mid - 40);
      const xEchoL = (i: number) => 24 + (i / Math.max(1, match.matched.length - 1)) * (mid - 40);
      const xEchoR = (i: number) => mid + 16 + (i / Math.max(1, match.forward.length - 1)) * (w - mid - 40);
      ctx.strokeStyle = "#ffffff18";
      ctx.beginPath();
      ctx.moveTo(mid, 16);
      ctx.lineTo(mid, h - 16);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff22";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(16, yOf(0));
      ctx.lineTo(w - 16, yOf(0));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = MUTED;
      ctx.font = "11px Inter, sans-serif";
      ctx.fillText("Matched window", 24, 18);
      ctx.fillText("What happened next", mid + 16, 18);
      ctx.fillText("0%", 8, yOf(0) - 4);
      drawLine(
        ctx,
        reference.map((_, i) => xRef(i)),
        reference.map((v) => yOf(v)),
        BLUE,
        2,
      );
      drawLine(
        ctx,
        match.matched.map((_, i) => xEchoL(i)),
        match.matched.map((v) => yOf(v)),
        GREEN,
        2,
      );
      drawLine(
        ctx,
        match.forward.map((_, i) => xEchoR(i)),
        match.forward.map((v) => yOf(v)),
        match.forwardReturn >= 0 ? GREEN : EMBER,
        2,
      );
    };
    paint();
    window.addEventListener("resize", paint);
    return () => window.removeEventListener("resize", paint);
  }, [match, reference]);

  if (!match) return <div className="echoes-empty">No echo selected.</div>;
  return (
    <div className="echoes-mirror" data-testid="echoes-mirror">
      <canvas ref={ref} />
      <div className="echoes-legend">
        <span>
          <i style={{ background: BLUE }} />
          Your window
        </span>
        <span>
          <i style={{ background: GREEN }} />
          Echo {match.startDate} – {match.endDate} · {Math.round(match.similarity * 100)}% · {formatSignedPct(match.forwardReturn)}
        </span>
      </div>
    </div>
  );
}
