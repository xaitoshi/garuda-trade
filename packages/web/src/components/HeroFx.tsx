import { useEffect, useRef } from "react";
import { PITCH, TOP, BOTTOM } from "./heroOpening";

/**
 * The opening of the hero knight's helmet wakes every few seconds in a muted Phoenix orange.
 *
 * Nothing is drawn by hand: `src` holds the artwork's own light pixels around the opening (every dot that borders the
 * dark dome of the helmet), taken from it by scripts/hero-art.ts, and they are painted on a layer that sits on the <img> with the same
 * object-fit and object-position. So the coloured dots are the white dots, pixel for pixel, never beside them.
 * Mostly dark; then the eyes glow up, blink once and fade. The knight itself never changes.
 */
const CYCLE = 7.5; // seconds between wakings: mostly darkness
const FIRST = 2.4; // the first waking, after the page settles
const GLOW = "rgba(170,70,10,"; // round the dots; their own colour is in the picture (scripts/hero-art.ts)
const PEAK = 0.72; // the brightest the dots get: lit, but never glaring
const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };

/** Long darkness, then the eyes glow up, smoulder with a slow breath, blink once (the lid falls from the top) and fade.
 * Only the eyes change: the knight round them keeps its brightness, because any change to the whole picture reads as a
 * flicker of the page.
 * reveal = how much of the opening is lit from the bottom (the lid), b = brightness, bloom = the glow round the dots. */
function phase(t: number) {
  const k = t < FIRST ? CYCLE : (t - FIRST) % CYCLE;
  if (k >= 4.2) return { reveal: 0, b: 0, bloom: 0 };
  const level = smooth(k / 0.7) * (1 - smooth((k - 3.3) / 0.9)) * (0.88 + 0.12 * Math.sin(k * 1.8));
  const lid = k > 2.0 && k < 2.45 ? Math.abs(1 - (2 * (k - 2.0)) / 0.45) : 1;
  return { reveal: 0.1 + 0.9 * lid, b: level * PEAK, bloom: 0.55 * level * lid };
}

export function HeroFx({ src, imgClass }: { src: string; imgClass: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const img = host?.querySelector<HTMLImageElement>(`img.${imgClass}`);
    if (!canvas || !host || !img) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const g = canvas.getContext("2d")!;
    let glow: HTMLImageElement | null = null;
    let raf = 0, dead = false, visible = true, t0 = 0, last = 0;
    let s = 1, ox = 0, oy = 0, dpr = 1;

    const layout = () => {
      const W = host.clientWidth, H = host.clientHeight;
      if (!img.naturalWidth || W < 4) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      const r = img.getBoundingClientRect(), hr = host.getBoundingClientRect();
      const pos = getComputedStyle(img).objectPosition.split(" ").map((p) => (p.endsWith("%") ? parseFloat(p) / 100 : 0.5));
      s = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);
      ox = r.left - hr.left + (r.width - img.naturalWidth * s) * (pos[0] ?? 0.5);
      oy = r.top - hr.top + (r.height - img.naturalHeight * s) * (pos[1] ?? 0.5);
    };

    const paint = (st: ReturnType<typeof phase>) => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      if (!glow || st.b <= 0.01 || st.reveal <= 0) return;
      g.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
      // only rows below the current level are lit
      const level = BOTTOM + PITCH - st.reveal * (BOTTOM - TOP + 2 * PITCH);
      g.save();
      g.beginPath(); g.rect(0, level, glow.width, BOTTOM + PITCH - level); g.clip();
      g.shadowColor = GLOW + Math.min(1, st.bloom) + ")";
      g.shadowBlur = (6 + 10 * st.bloom) * dpr * s;
      g.globalAlpha = Math.min(1, st.b);
      g.drawImage(glow, 0, 0);
      g.restore();
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (dead || !visible || document.hidden || !glow) return;
      if (now - last < 1000 / 40) return;
      last = now;
      if (!t0) t0 = now;
      paint(phase((now - t0) / 1000));
    };

    const io = new IntersectionObserver((es) => { visible = es[es.length - 1]?.isIntersecting ?? true; });
    io.observe(host);
    const ro = new ResizeObserver(layout);
    ro.observe(host);
    const probe = new Image();
    probe.onload = () => {
      if (dead) return;
      glow = probe; layout();
      if (reduce) paint({ reveal: 1, b: PEAK, bloom: 0.3 }); // lit, still
      else raf = requestAnimationFrame(frame);
    };
    probe.src = src;
    return () => { dead = true; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); };
  }, [src, imgClass]);

  return <canvas ref={ref} className="hero-fx" aria-hidden />;
}
