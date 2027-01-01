import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { COMMON_RULES, PAID_TIER_ORDER, TIERS } from "@garuda/rules";
import { XMarketsButton } from "../../components/XMarkets";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/hooks";
import { pct, px, usd } from "../../lib/format";
import { useSession } from "../../lib/session";
import { Facts, Questions, stepsOf } from "./copy";
import { field } from "./field";
import { CLASH, Dots } from "./Fighter";
import { equityAt, RUN_ASPECT, runY } from "./shapes";
import { DotBar, Go, Rise, shapeOfTier } from "./kit";

/** The home page on a phone: plain sections one under another, each picture in its own place in the page. */
export function Pocket() {
  const { rules } = useSession();
  const c = rules?.common ?? COMMON_RULES, t = rules?.tiers ?? TIERS;
  const sol = usePoll(() => api.candles("SOL", "1h", 28), 120_000, "al-sol", true, "al-sol");
  const candles = sol.data?.candles.slice(-28), enough = (candles?.length ?? 0) >= 12;
  const [rev, setRev] = useState(0);
  useEffect(() => { if (enough) { field.setCandles(candles!); setRev((n) => n + 1); } }, [sol.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, []);
  const last = candles?.[candles.length - 1], first = candles?.[0], move = last && first ? last.close / first.open - 1 : 0;
  const [intro, ...steps] = stepsOf(c);

  return (
    <main className="pocket" data-testid="landing">
      <section className="ph-hero" id="top">
        <Dots className="ph-dots" shape="hero" n={11000} gather lite label="A Garuda knight made of dots" />
        <div>
          <Rise as="h1">{"The First Gamified\nProp Firm\non Solana"}</Rise>
          <p className="al-by">Powered by <img src="/brand/phoenix-mark.png" width={20} height={20} alt="" /> Phoenix</p>
          <div className="cta-row">
            <Go to="/challenges" testid="cta-challenge">Start your challenge</Go>
            <Go to="/challenges" ghost testid="cta-demo">Free demo</Go>
            <XMarketsButton />
          </div>
          <Facts />
        </div>
      </section>

      <section id="how">
        <Rise>{intro![0]}</Rise>
        <p className="al-lead">{intro![1]}</p>
        <Run target={c.profitTargetPct} floor={c.maxDrawdownPct} />
      </section>

      <section id="steps">
        <ol className="ph-steps">{steps.map(([h, p], i) => <li key={h}><i aria-hidden>{i + 1}</i><h3>{h}</h3><p>{p}</p></li>)}</ol>
      </section>

      <section id="prices">
        <Rise>{"Live book fills."}</Rise>
        <p className="al-lead">Orders walk the real Phoenix orderbook. Challenges run on simulated accounts. Try the free demo first.</p>
        <p className="ph-quote" data-testid="sol-quote">{enough && last ? <><b>SOL</b><span>${px(last.close, "SOL")}</span><em className={move < 0 ? "dn" : "up"}>{move < 0 ? "" : "+"}{(move * 100).toFixed(2)}%</em></> : <b>Sample chart</b>}</p>
        <Dots className="ph-dots ph-chart" shape="candles" n={7000} rev={rev} gather lite />
        <Go to="/challenges/markets" ghost>See every market</Go>
      </section>

      <Trials c={c} t={t} />
      <Boss />

      <section id="payouts">
        <Rise>{"Win it.\nWithdraw it."}</Rise>
        <Dots className="ph-dots ph-split" shape="split" n={8000} gather lite label={pct(c.profitSplit, 0)} />
        <p className="al-lead">Funded traders keep {pct(c.profitSplit, 0)} of profit, paid in USDC.</p>
        <dl className="ph-list">
          <div><dt>Smallest payout</dt><dd>{usd(c.minPayoutUsd)}</dd></div>
          <div><dt>Profit to level up</dt><dd>{pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)}</dd></div>
        </dl>
        <Go to="/verify" ghost>See all payouts</Go>
      </section>

      <section id="faq">
        <Rise>{"Questions."}</Rise>
        <div className="al-qa"><Questions /></div>
      </section>

      <section className="ph-end" id="go">
        <div className="ph-pair">
          <Dots className="ph-dots" shape="hero" n={6000} gather lite />
          <Dots className="ph-dots" shape="phoenix" n={2600} gather lite />
        </div>
        <Rise>{"Slay the *Phoenix."}</Rise>
        <div className="cta-row">
          <Go to="/challenges">Start a challenge</Go>
          <Go to="/challenges" ghost>Free demo</Go>
        </div>
        <Fire />
      </section>
    </main>
  );
}

function useSeen<T extends Element>(ref: RefObject<T | null>, margin = "0px"): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setSeen(e!.isIntersecting), { rootMargin: margin });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, [ref, margin]);
  return seen;
}

/** The example account: its line is drawn when it comes into view. */
function Run({ target, floor }: { target: number; floor: number }) {
  const ref = useRef<HTMLDivElement>(null), seen = useSeen(ref, "-18% 0px");
  const [on, setOn] = useState(false);
  useEffect(() => { if (seen) setOn(true); }, [seen]);
  const W = 100 * RUN_ASPECT, y = (e: number) => (0.5 - runY(e)) * 100;
  const pts = Array.from({ length: 90 }, (_, i) => `${((i / 89) * W).toFixed(1)},${y(equityAt(i / 89)).toFixed(1)}`).join(" ");
  const label = (e: number, children: ReactNode, cls: string) => <span className={cls} style={{ top: `${y(e)}%` }}>{children}</span>;
  return (
    <div className={`ph-run ${on ? "on" : ""}`} ref={ref} role="img" aria-label={`Example run: an account reaches plus ${pct(target, 0)} without touching minus ${pct(floor, 0)}`}><div>
      <svg viewBox={`0 0 ${W} 100`} preserveAspectRatio="none" aria-hidden>
        <path d={`M1 ${y(target)}H${W}`} className="t" /><path d={`M1 ${y(0)}H${W}`} className="z" /><path d={`M1 ${y(-floor)}H${W}`} className="f" />
        <polyline points={pts} />
      </svg>
      {label(target, <>Target +{pct(target, 0)}</>, "t")}{label(-floor, <>Floor -{pct(floor, 0)}</>, "f")}
      <small>Example run</small>
    </div></div>
  );
}

const TRADES = [0, -0.2, 0.1, 0.4, 0.75, 1];
/** The fight plays by itself while it is on the screen: trades close, the sword lands, the Phoenix bursts and gathers again. */
function Boss() {
  const { rules } = useSession(), c = rules?.common ?? COMMON_RULES, ex = (rules?.tiers ?? TIERS).squire;
  const ref = useRef<HTMLDivElement>(null), seen = useSeen(ref, "-25% 0px");
  const [at, setAt] = useState(0), [blow, setBlow] = useState(false);
  useEffect(() => {
    if (!seen || field.reduce) return;
    // the last trade is the blow itself: the bar falls when the sword lands and fills when the Phoenix rises
    const s = (v: number) => v * 1000;
    const ts = blow
      ? [setTimeout(() => setAt(TRADES.length - 1), s(CLASH.hit)), setTimeout(() => setAt(0), s(CLASH.rise + 0.5)), setTimeout(() => setBlow(false), s(CLASH.end))]
      : [setTimeout(() => (at === TRADES.length - 2 ? setBlow(true) : setAt(at + 1)), at ? 1100 : 1600)];
    return () => ts.forEach(clearTimeout);
  }, [seen, blow, blow ? -1 : at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!seen) { setBlow(false); setAt(0); } }, [seen]);
  const closed = TRADES[at]!, goal = ex.accountSize * c.profitTargetPct, room = ex.accountSize * c.maxDrawdownPct;
  return (
    <section id="boss">
      <Rise>{"Your PnL\nis *the *sword."}</Rise>
      <p className="al-lead">Profit chips the boss. Losses hurt your knight.</p>
      <div className={`ph-boss ${blow ? "blow" : ""}`} ref={ref}>
        <Dots className="ph-dots" shape="clash" n={9000} gather lite strike={blow} hit={!blow && closed > 0 ? at : 0} label="The knight strikes the Phoenix" />
      </div>
      <div className="al-hp">
        <div><b>The Phoenix</b><span>{usd(goal * (1 - closed))} to go</span></div>
        <DotBar value={Math.min(1, 1 - closed)} n={30} hot label="The Phoenix, health" />
        <div><b>Your knight</b><span>{usd(room + goal * closed)} until it falls</span></div>
        <DotBar value={Math.min(1, 1 + (goal * closed) / room)} n={30} label="Your knight, health" />
        <small>Example: a {usd(ex.accountSize)} account with {usd(Math.abs(goal * closed))} of closed {closed < 0 ? "loss" : "profit"}.</small>
      </div>
    </section>
  );
}

/** One knight above, the sizes below it in a row to swipe. */
function Trials({ c, t }: { c: { profitTargetPct: number; dailyLossPct: number; maxDrawdownPct: number; profitSplit: number }; t: Record<(typeof PAID_TIER_ORDER)[number], { name: string; fee: number; accountSize: number }> }) {
  const waitlist = new Set<string>(usePoll(() => api.launch(), 60_000, "launch-home", true, "launch").data?.waitlist ?? []);
  const row = useRef<HTMLDivElement>(null), [at, setAt] = useState(1);
  const go = (i: number, smooth = true) => { const r = row.current, k = r?.children[i] as HTMLElement | undefined; if (r && k) r.scrollTo({ left: k.offsetLeft - (r.clientWidth - k.offsetWidth) / 2, behavior: smooth ? "smooth" : "auto" }); };
  useEffect(() => { go(1, false); }, []);
  const onScroll = () => {
    const r = row.current!, k = r.children[0] as HTMLElement, step = (r.children[1] as HTMLElement).offsetLeft - k.offsetLeft;
    setAt(Math.max(0, Math.min(PAID_TIER_ORDER.length - 1, Math.round((r.scrollLeft + r.clientWidth / 2 - k.offsetLeft - k.offsetWidth / 2) / step))));
  };
  return (
    <section id="knights">
      <Rise>{"Pick your trial."}</Rise>
      <p className="al-lead">Same rules at every size. Pay the fee in USDC.</p>
      <Dots className="ph-dots ph-knight" shape={shapeOfTier(PAID_TIER_ORDER[at]!)} n={8000} gather lite label={`${t[PAID_TIER_ORDER[at]!].name} made of dots`} />
      <div className="ph-row" ref={row} onScroll={onScroll}>
        {PAID_TIER_ORDER.map((id) => {
          const s = t[id];
          return (
            <article key={id}>
              <div className="ph-name"><h3>{s.name} Trial</h3><b>{usd(s.accountSize)}</b></div>
              <dl className="ph-list">
                <div><dt>Profit target</dt><dd>{usd(s.accountSize * c.profitTargetPct)}</dd></div>
                <div><dt>Daily loss</dt><dd>{usd(s.accountSize * c.dailyLossPct)}</dd></div>
                <div><dt>Max drawdown</dt><dd>{usd(s.accountSize * c.maxDrawdownPct)}</dd></div>
                <div><dt>Profit split</dt><dd>{pct(c.profitSplit, 0)}</dd></div>
              </dl>
              <Go to={`/challenges?tier=${id}`}>{waitlist.has(id) ? "Join the waitlist" : `Start for ${usd(s.fee)}`}</Go>
            </article>
          );
        })}
      </div>
      <div className="ph-pages" role="group" aria-label="Challenge size">{PAID_TIER_ORDER.map((id, i) => <button key={id} type="button" aria-pressed={i === at} aria-label={t[id].name} className={i === at ? "on" : ""} onClick={() => go(i)} />)}</div>
    </section>
  );
}

const GLOW = ["#5a1f04", "#a83c06", "#ff690d", "#ff9a4a", "#ffe3a8"];
/** Fire at the foot of the page, drawn with few dots and few frames. */
function Fire() {
  const ref = useRef<HTMLCanvasElement>(null), seen = useSeen(ref);
  useEffect(() => {
    const c = ref.current!, g = c.getContext("2d");
    if (!seen || !g) return;
    const S = 8, D = Math.min(2, devicePixelRatio || 1), W = c.clientWidth, H = c.clientHeight, cols = Math.ceil(W / S), rows = Math.ceil(H / S);
    c.width = W * D; c.height = H * D;
    let raf = 0, was = -99;
    const draw = (now: number) => {
      if (!field.reduce) raf = requestAnimationFrame(draw);
      if (now - was < 48) return;
      was = now;
      const t = now / 1000, heaps = GLOW.map(() => new Path2D());
      for (let x = 0; x < cols; x++) {
        const u = x / cols, edge = Math.abs(u - 0.5) * 2;
        const top = 0.3 + 0.34 * edge * edge + 0.17 * Math.sin(u * 9 + t * 1.1) + 0.11 * Math.sin(u * 21 - t * 1.9) + 0.06 * Math.sin(u * 43 + t * 3.1);
        for (let y = 0; y < rows; y++) {
          const heat = top - y / rows + 0.05 * Math.sin(x * 1.7 + y * 0.9 - t * 4);
          if (heat <= 0) continue;
          const k = Math.min(4, Math.floor(heat * 9)), r = S * (0.2 + 0.06 * k), cx = x * S + S / 2, cy = H - y * S - S / 2;
          heaps[k]!.moveTo(cx + r, cy); heaps[k]!.arc(cx, cy, r, 0, 6.283);
        }
      }
      g.setTransform(D, 0, 0, D, 0, 0); g.clearRect(0, 0, W, H);
      heaps.forEach((p, k) => { g.fillStyle = GLOW[k]!; g.fill(p); });
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [seen]);
  return <canvas ref={ref} className="ph-fire" aria-hidden />;
}
