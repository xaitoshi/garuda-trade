import { useEffect, useRef } from "react";
import { useWorld } from "../worlds/world";

/**
 * Garuda Points mark: a dot-matrix tapered cross (lit orange dots on a dim dot grid) drawn on a canvas.
 * - assemble: on mount the lit dots fly in from a scatter and settle (about 0.8 s)
 * - shimmer: one soft diagonal pass every few seconds (rare, not a loop of noise)
 * - burst: dots radiate out from the mark when points are earned; "big" (pass / funded bonus) is larger and longer
 * - pulse: a short ripple when points are applied at checkout
 * Everything is a pure function of time since each event. prefers-reduced-motion draws one still frame and skips the rest.
 * The canvas pauses when the tab is hidden or the star is off screen.
 */
export interface DotStarProps {
  /** CSS px of the star box. */
  size: number;
  /** Dots across (odd numbers centre best). */
  cols?: number;
  /** Change id to fire a burst. */
  burst?: { id: number; big?: boolean } | null;
  /** Change to fire a pulse. */
  pulse?: number;
  /** Dim the star (no balance). */
  dim?: boolean;
  className?: string;
  "data-testid"?: string;
}

const EASE = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const BACK = (x: number) => { const c1 = 1.70158, c3 = c1 + 1; const v = Math.min(1, Math.max(0, x)); return 1 + c3 * Math.pow(v - 1, 3) + c1 * Math.pow(v - 1, 2); };
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Tapered cross (option C): 4 equal arms, diamond-tapered, wider at the centre, a single dot at each tip.
 * Normalised coords x, y in [-1, 1]: on = |x| <= 0.32*(1-|y|) + 0.06  or  |y| <= 0.32*(1-|x|) + 0.06.
 */
export function taperedCross(x: number, y: number): boolean {
  return Math.abs(x) <= 0.32 * (1 - Math.abs(y)) + 0.06 || Math.abs(y) <= 0.32 * (1 - Math.abs(x)) + 0.06;
}

interface Dot { x: number; y: number; lit: boolean; d: number; sx: number; sy: number; delay: number }

/** The grid, once per cols: which dots are lit, their distance from the centre, and a seeded scatter start. */
/** Name kept from the star version. */
export function starDots(cols: number): Dot[] {
  const r = rng(cols * 7919);
  const out: Dot[] = [];
  const half = (cols - 1) / 2;
  for (let j = 0; j < cols; j++) {
    for (let i = 0; i < cols; i++) {
      const ux = (i - half) / (half + 0.35);
      const uy = (j - half) / (half + 0.35);
      const lit = taperedCross(ux, uy);
      const a = r() * Math.PI * 2;
      const rad = 0.9 + r() * 0.9;
      out.push({ x: i, y: j, lit, d: Math.hypot(ux, uy), sx: Math.cos(a) * rad * half, sy: Math.sin(a) * rad * half, delay: r() * 0.25 });
    }
  }
  return out;
}

const LIT = [255, 95, 1];
const HOT = [255, 206, 170];
const UNLIT = "rgba(255,255,255,0.075)";

export function DotStar({ size, cols = 11, burst, pulse, dim, className, ...rest }: DotStarProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const led = Boolean(useWorld()?.led);
  const ev = useRef({ born: 0, burstAt: -1e9, big: false, pulseAt: -1e9 });
  const reduced = useRef(false);
  const kick = useRef<() => void>(() => {});
  const lastBurst = useRef<number | undefined>(burst?.id);
  const lastPulse = useRef<number | undefined>(pulse);

  useEffect(() => {
    if (burst && burst.id !== lastBurst.current) {
      lastBurst.current = burst.id;
      ev.current.burstAt = performance.now();
      ev.current.big = Boolean(burst.big);
      kick.current();
    }
  }, [burst]);
  useEffect(() => {
    if (pulse !== undefined && pulse !== lastPulse.current) {
      lastPulse.current = pulse;
      ev.current.pulseAt = performance.now();
      kick.current();
    }
  }, [pulse]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    reduced.current = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dots = starDots(cols);
    const pad = size * 1.6; // room for the burst around the star
    const full = size + pad * 2;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    c.width = Math.round(full * dpr);
    c.height = Math.round(full * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pitch = size / cols;
    const rDot = pitch * (led ? 0.46 : 0.36);
    const cx = pad + size / 2;
    const cy = pad + size / 2;
    const half = (cols - 1) / 2;
    const parts = (() => {
      const r = rng(cols * 31 + 7);
      return Array.from({ length: 40 }, () => ({ a: r() * Math.PI * 2, v: 0.55 + r() * 0.7, s: 0.6 + r() * 0.8, main: r() > 0.25 }));
    })();
    ev.current.born = performance.now();
    let raf = 0;
    let nap = 0;
    let visible = true;

    const draw = (now: number) => {
      const e = ev.current;
      ctx.clearRect(0, 0, full, full);
      const ta = reduced.current ? 10 : (now - e.born) / 1000; // assemble clock
      const tb = (now - e.burstAt) / 1000;
      const tp = (now - e.pulseAt) / 1000;
      const bDur = e.big ? 1.8 : 1.0;
      const bOn = !reduced.current && tb >= 0 && tb < bDur;
      const pOn = !reduced.current && tp >= 0 && tp < 0.7;
      // star pop on burst (bigger for a bonus) and a gentle swell on pulse
      let scale = 1;
      if (bOn) scale += (e.big ? 0.28 : 0.14) * Math.sin(Math.PI * Math.min(1, tb / (e.big ? 0.7 : 0.45))) * (tb < (e.big ? 0.7 : 0.45) ? 1 : 0);
      if (pOn) scale += 0.08 * Math.sin(Math.PI * (tp / 0.7));
      // one shimmer pass every 5.5 s, after the assemble
      const sh = reduced.current ? -9 : ((ta - 1.2) % 5.5) / 1.1; // 0..1 during the pass
      for (const d of dots) {
        const gx = (d.x - half) * pitch * scale;
        const gy = (d.y - half) * pitch * scale;
        if (!d.lit) {
          ctx.fillStyle = UNLIT;
          ctx.globalAlpha = EASE(ta / 0.5);
          ctx.beginPath();
          ctx.arc(cx + (d.x - half) * pitch, cy + (d.y - half) * pitch, rDot * 0.82, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        const k = EASE((ta - d.delay - (1 - Math.min(1, d.d)) * 0.15) / 0.65);
        const x = cx + gx + d.sx * pitch * (1 - k);
        const y = cy + gy + d.sy * pitch * (1 - k);
        let b = 0.62 + 0.38 * (1 - Math.min(1, d.d)); // brighter toward the centre
        if (sh >= 0 && sh <= 1) {
          const band = (d.x + d.y) / (cols * 2 - 2); // 0..1 diagonal
          b += 0.45 * Math.max(0, 1 - Math.abs(band - sh) * 6);
        }
        if (pOn) b += 0.5 * Math.max(0, 1 - Math.abs(d.d - tp / 0.5) * 3);
        if (bOn) b += (e.big ? 0.7 : 0.4) * (1 - tb / bDur);
        if (dim) b *= led ? 0.8 : 0.45;
        b = Math.min(1.35, b);
        if (led) {
          const r = rDot * (0.9 + 0.1 * k), core = Math.max(0, Math.min(1, (b - 0.66) * 2.6));
          ctx.globalAlpha = k * Math.max(0.35, Math.min(1, b));
          ctx.fillStyle = "rgb(255,105,13)";
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
          if (core > 0.03) {
            ctx.globalAlpha *= core;
            ctx.fillStyle = "rgb(255,227,168)";
            ctx.beginPath(); ctx.arc(x, y, r * 0.66, 0, Math.PI * 2); ctx.fill();
          }
          continue;
        }
        const w = Math.max(0, Math.min(1, b - 0.85) * 2.5);
        const col = LIT.map((g, i) => Math.round(g + (HOT[i]! - g) * w));
        ctx.globalAlpha = k * Math.min(1, b);
        ctx.fillStyle = "rgb(" + col.join(",") + ")";
        ctx.shadowColor = "rgba(255,95,1,0.65)";
        ctx.shadowBlur = dim ? 0 : rDot * 1.6;
        ctx.beginPath();
        ctx.arc(x, y, rDot * (0.9 + 0.1 * k), 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
      if (bOn) {
        // radiating dots and a dotted shock ring
        const n = e.big ? 40 : 16;
        const p = EASE(tb / bDur);
        const reach = (e.big ? 1.55 : 1.05) * size;
        for (let i = 0; i < n; i++) {
          const q = parts[i % parts.length]!;
          const dist = size * 0.35 + reach * p * q.v;
          const fall = e.big ? 0.25 * size * p * p : 0;
          ctx.globalAlpha = Math.max(0, 1 - tb / bDur) * 0.95;
          ctx.fillStyle = q.main ? "rgb(255,95,1)" : "rgb(255,206,170)";
          ctx.beginPath();
          ctx.arc(cx + Math.cos(q.a) * dist, cy + Math.sin(q.a) * dist + fall, rDot * q.s * (1 - 0.5 * p), 0, Math.PI * 2);
          ctx.fill();
        }
        const ring = BACK(tb / (bDur * 0.6));
        const rr = size * 0.4 + size * (e.big ? 1.1 : 0.7) * ring;
        const steps = e.big ? 36 : 24;
        ctx.globalAlpha = Math.max(0, 1 - tb / (bDur * 0.7)) * 0.7;
        ctx.fillStyle = "rgb(255,95,1)";
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * Math.PI * 2;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, rDot * 0.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    const loop = (now: number) => {
      draw(now);
      raf = 0;
      if (reduced.current || !visible || document.hidden) return;
      // Between two passes nothing moves, so the star sleeps until the next one (or until a burst or a pulse wakes it).
      const e = ev.current, ta = (now - e.born) / 1000, into = (ta - 1.2) % 5.5;
      const busy = ta < 1.3 || into <= 1.15 || now - e.burstAt < 1900 || now - e.pulseAt < 800;
      if (busy) raf = requestAnimationFrame(loop);
      else nap = window.setTimeout(kick.current, (5.5 - into) * 1000);
    };
    kick.current = () => { clearTimeout(nap); if (!raf) raf = requestAnimationFrame(loop); };
    const io = typeof IntersectionObserver === "function" ? new IntersectionObserver((es) => { visible = es.some((x) => x.isIntersecting); if (visible) kick.current(); }) : undefined;
    io?.observe(c);
    const onVis = () => { if (!document.hidden) kick.current(); };
    document.addEventListener("visibilitychange", onVis);
    draw(performance.now());
    kick.current();
    return () => { cancelAnimationFrame(raf); clearTimeout(nap); io?.disconnect(); document.removeEventListener("visibilitychange", onVis); kick.current = () => {}; };
  }, [size, cols, dim, led]);

  const pad = size * 1.6;
  return (
    <span className={"dot-star" + (className ? " " + className : "")} style={{ width: size, height: size }} aria-hidden {...rest}>
      <canvas ref={ref} style={{ width: size + pad * 2, height: size + pad * 2, left: -pad, top: -pad }} />
    </span>
  );
}
