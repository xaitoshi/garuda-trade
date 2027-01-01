import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/hooks";
import { px } from "../../lib/format";
import { field } from "./field";
import { Dots } from "./Fighter";

const PHONE = matchMedia("(max-width:820px)");
/** A phone gets pictures that scroll with the page instead of the field behind it. */
export function usePhone(): boolean {
  return useSyncExternalStore((f) => { PHONE.addEventListener("change", f); return () => PHONE.removeEventListener("change", f); }, () => PHONE.matches);
}

const SHAPE: Record<string, string> = { demo: "mark", pixel_knight: "pixel", squire: "squire", knight: "knight", paladin: "paladin", ascended: "ascended" };
export const ASPECT: Record<string, number> = { hero: 0.85, paladin: 0.98, squire: 0.86, knight: 0.77, ascended: 1.04, pixel: 0.7, phoenix: 1.62, strike: 2, mark: 0.6, split: 2.3, candles: 2, run: 1.72, dust: 1 };
export const aspectOf = (s: string) => (s.startsWith("duel:") ? 2.36 : (ASPECT[s] ?? 1));
export const shapeOfTier = (t: string) => SHAPE[t] ?? "squire";

/** The still picture of a shape, shown by the stylesheet only when the live dots cannot run. */
export function Still({ shape, className = "" }: { shape: string; className?: string }) {
  if (shape.startsWith("duel:")) return <span className={`al-img al-img-duel ${className}`} aria-hidden><Pic shape={shape.slice(5)} /><Pic shape="phoenix" /></span>;
  if (shape === "candles") return <span className="al-img al-img-c" aria-hidden />;
  if (shape === "split") return <span className={`al-img al-img-split ${className}`} aria-hidden>{Math.round(field.facts.split * 100)}<i>%</i></span>;
  return <span className={`al-img ${className}`} aria-hidden><Pic shape={shape} /></span>;
}
const Pic = ({ shape }: { shape: string }) => {
  const s = shape;
  return <img src={shape === "mark" ? "/logo-white.svg" : `/art/worlds/fusion/still-${s}.webp?v=4`} alt="" loading="lazy" decoding="async" draggable={false} />;
};

/** A place on a page where the site's dots gather into a picture. */
type StageProps = { shape: string; className?: string; style?: CSSProperties; turn?: number; hpK?: number; hpB?: number; scale?: number; light?: number; label?: string; children?: ReactNode };
export function Stage(p: StageProps) {
  return usePhone() ? <PhoneStage {...p} /> : <WideStage {...p} />;
}
function PhoneStage({ shape, className = "", style, light = 1, label, children }: StageProps) {
  const duel = shape.startsWith("duel:");
  return (
    <div className={`al-stage ph-stage ${duel ? "two" : ""} ${className}`} style={style} role={label ? "img" : undefined} aria-label={label}>
      <span style={light < 1 ? { opacity: light } : undefined}><Dots shape={duel ? shape.slice(5) : shape} className="ph-dots" n={7000} gather lite /></span>
      {duel && <span><Dots shape="phoenix" className="ph-dots" n={2600} gather lite /></span>}
      {children}
    </div>
  );
}
function WideStage({ shape, className = "", style, turn = 0, hpK, hpB, scale = 1, light = 1, label, children }: StageProps) {
  const ref = useRef<HTMLDivElement>(null);
  const live = useRef({ shape, turn, hpK, hpB, scale, light });
  live.current = { shape, turn, hpK, hpB, scale, light };
  useEffect(() => field.drive((W, H) => {
    const r = ref.current?.getBoundingClientRect(), p = live.current;
    if (!r || r.width < 20 || r.height < 20 || r.bottom < -80 || r.top > H + 80) return { a: { shape: "dust", x: W / 2, y: H / 2, h: H }, light: 0.5 };
    return { a: { shape: p.shape, x: r.left + r.width / 2, y: r.top + r.height / 2, h: Math.min(r.height, r.width / aspectOf(p.shape)) * p.scale, turn: p.turn }, hpK: p.hpK, hpB: p.hpB, light: p.light, gain: 0.8 };
  }), []);
  return <div ref={ref} className={`al-stage ${className}`} style={style} role={label ? "img" : undefined} aria-label={label}><Still shape={shape} />{children}</div>;
}

/** Leans towards the pointer and springs back. */
export function Mag({ children, pull = 0.28 }: { children: ReactNode; pull?: number }) {
  return <span className="al-mag">{children}</span>;
}

/** Words rise one after another the first time the line is seen. "*word" is orange. */
export function Rise({ as: T = "h2", children, className = "" }: { as?: "h1" | "h2"; children: string; className?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setOn(true); }, { rootMargin: "0px 0px -10% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  let i = 0;
  return (
    <T ref={ref} className={`al-rise ${on ? "on" : ""} ${className}`} aria-label={children.replace(/\n/g, " ").replace(/\*/g, "")}>
      {children.split("\n").map((line, l) => (
        <span key={l} className="al-line" aria-hidden>{line.split(" ").map((w, k) => <span key={k} className="al-w"><i className={w.startsWith("*") ? "hot" : ""} style={{ ["--i" as string]: i++ }}>{w.replace("*", "")}</i> </span>)}</span>
      ))}
    </T>
  );
}

const DOTS = "·•:∙";
/** A figure that changes through a few dots, digit after digit. */
export function Figure({ value, className = "" }: { value: string; className?: string }) {
  const [text, setText] = useState(value);
  const first = useRef(true);
  useEffect(() => {
    if (first.current || field.reduce) { first.current = false; setText(value); return; }
    let n = 0;
    const t = window.setInterval(() => {
      n++;
      setText([...value].map((c, i) => (n > 2 + i * 1.4 || !/[0-9]/.test(c) ? c : DOTS[(n + i) % DOTS.length]!)).join(""));
      if (n > 4 + value.length * 1.4) { clearInterval(t); setText(value); }
    }, 38);
    return () => { clearInterval(t); setText(value); };
  }, [value]);
  return <span className={`al-fig ${className}`} role="img" aria-label={value}><span aria-hidden>{text}</span></span>;
}

/** A row of round dots, some of them lit. */
export function DotBar({ value, n = 24, hot, flip, label, className = "" }: { value: number; n?: number; hot?: boolean; flip?: boolean; label?: string; className?: string }) {
  const lit = Math.max(0, Math.min(n, Math.ceil(value * n - 0.001)));
  return <span className={`al-dots ${hot ? "hot" : ""} ${flip ? "flip" : ""} ${className}`} {...(label ? { role: "progressbar", "aria-label": label, "aria-valuenow": Math.round(value * 100), "aria-valuemin": 0, "aria-valuemax": 100 } : { "aria-hidden": true })}>{Array.from({ length: n }, (_, i) => <i key={i} className={i < lit ? "on" : ""} style={{ ["--i" as string]: i }} />)}</span>;
}

const WATCH = ["SOL", "BTC", "GOLD", "NVDA"];
/** Live prices from the venue. Nothing is shown until the first answer. */
export function Ticker() {
  const q = usePoll(async () => {
    const r = await Promise.allSettled(WATCH.map((s) => api.market(s, 1)));
    return r.flatMap((x, i) => (x.status === "fulfilled" && x.value.mark > 0 ? [{ s: WATCH[i]!, p: x.value.mark }] : []));
  }, 5000, "al-ticker", true, "al-ticker");
  const was = useRef<Record<string, number>>({});
  useEffect(() => { const t = window.setTimeout(() => { for (const r of q.data ?? []) was.current[r.s] = r.p; }, 900); return () => clearTimeout(t); }, [q.data]);
  const rows = q.data ?? [];
  return (
    <div className={`al-tick ${rows.length ? "on" : ""}`} data-testid="live-prices">
      <span className="al-tick-l"><i aria-hidden />Live Phoenix prices</span>
      {rows.map((r) => { const d = Math.sign(r.p - (was.current[r.s] ?? r.p)); return <span key={r.s} className="al-tick-i"><b>{r.s}</b><span key={r.p} className={d > 0 ? "up" : d < 0 ? "dn" : ""}>${px(r.p, r.s)}</span></span>; })}
    </div>
  );
}

export const Go = ({ to, children, ghost, testid }: { to: string; children: ReactNode; ghost?: boolean; testid?: string }) => (
  <Mag><Link className={`al-btn ${ghost ? "ghost" : ""}`} to={to} data-testid={testid}>{children}</Link></Mag>
);
