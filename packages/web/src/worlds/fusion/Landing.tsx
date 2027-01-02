import { useEffect, useRef, useState } from "react";
import { COMMON_RULES, PAID_TIER_ORDER, TIERS } from "@garuda/rules";
import { XMarketsButton } from "../../components/XMarkets";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/hooks";
import { fallbackScalingTable } from "../../lib/knight";
import { pct, px, usd } from "../../lib/format";
import { useSession } from "../../lib/session";
import { useLandingVisit } from "../../lib/landingVisit";
import { field, type Frame, type Place } from "./field";
import { equityAt, HIT, RUN_ASPECT, runY } from "./shapes";
import { DotBar, Figure, Go, Rise, Still, Ticker, shapeOfTier, usePhone } from "./kit";
import { Facts, Questions, stepsOf } from "./copy";
import { Pocket } from "./Pocket";

const FALLBACK = { pixel_knight: TIERS.pixel_knight, squire: TIERS.squire, knight: TIERS.knight, paladin: TIERS.paladin, ascended: TIERS.ascended };
const START = 10_000; // the example account on this page: the Knight size
const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const kfmt = (n: number) => `$${n % 1000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)}k`;
const SCENES = [["top", "Start"], ["prices", "Markets"], ["how", "How it works"], ["knights", "Knights"], ["boss", "The boss"], ["payouts", "Payouts"], ["faq", "FAQ"], ["go", "Begin"]] as const;
const N = PAID_TIER_ORDER.length;

/* The fight, along its own scroll: the bars, the lunge, the blow, the fall. */
const LUNGE = 0.53, BLOW = 0.67;
/** Closed result of the example account, as a share of its target: one lost trade, then four won ones. */
const TRADES: [number, number][] = [[0, 0], [0.06, 0], [0.12, -0.2], [0.24, -0.2], [0.3, 0.1], [0.44, 0.1], [0.5, 0.4], [0.63, 0.4], [0.69, 0.75], [0.88, 0.75], [0.94, 1]];
const closedAt = (v: number) => { let i = 1; while (i < TRADES.length - 1 && TRADES[i]![0] < v) i++; const [a, p] = TRADES[i - 1]!, [b, q] = TRADES[i]!; return p + (q - p) * smooth(a, b, v); };

/** Where a scene's picture sits in the window. */
function placeOf(i: number, W: number, H: number, tier: string): Place {
  const at = (shape: string, x: number, y: number, h: number, turn = 0, tilt = 0): Place => ({ shape, x: x * W, y: y * H, h, turn, tilt });
  switch (i) {
    case 0: return at("hero", 0.715, 0.565, Math.min(H * 0.99, W * 0.52), -0.1);
    case 1: return at("candles", 0.65, 0.46, Math.min(H * 0.62, W * 0.3), -0.46, 0.14);
    case 2: return at("run", 0.655, 0.53, Math.min(H * 0.62, (W * 0.54) / RUN_ASPECT));
    case 3: return at(shapeOfTier(tier), 0.52, 0.55, Math.min(H * 0.84, W * 0.42));
    case 4: return at("fight", 0.755, 0.545, Math.min(H * 0.96, W * 0.5));
    case 5: return at("split", 0.5, 0.36, Math.min(H * 0.62, W * 0.36, Math.max(200, H - 345)), -0.12); // the words under it need 345px
    case 6: return at("mark", 0.19, 0.69, H * 0.42, 0.35);
    default: return at("duel:hero", 0.485, 0.37, Math.min(H * 0.55, W * 0.36));
  }
}

export function Landing() {
  const phone = usePhone();
  useLandingVisit(phone ? "phone" : "pc");
  return phone ? <Pocket /> : <Wide />;
}

function Wide() {
  const { rules } = useSession();
  const c = rules?.common ?? COMMON_RULES;
  const t = rules?.tiers ?? FALLBACK;
  const waitlist = new Set<string>(usePoll(() => api.launch(), 60_000, "launch-home", true, "launch").data?.waitlist ?? []);
  const sol = usePoll(() => api.candles("SOL", "1h", 28), 120_000, "al-sol", true, "al-sol");
  const candles = sol.data?.candles.slice(-28);
  const enough = (candles?.length ?? 0) >= 12;
  useEffect(() => { if (enough) field.setCandles(candles!); }, [sol.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const root = useRef<HTMLElement>(null);
  const [tier, setTier] = useState(0);
  const [at, setAt] = useState(0);
  const [step, setStep] = useState(0);
  const [closed, setClosed] = useState(0);
  const fight = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    document.documentElement.classList.add("al-home");
    return () => document.documentElement.classList.remove("al-home");
  }, []);

  useEffect(() => {
    const secs = [...root.current!.querySelectorAll<HTMLElement>("[data-scene]")];
    let tops: number[] = [], sizes: number[] = [], view = 0;
    const pin = root.current!.querySelector<HTMLElement>(".al-pin")!;
    const measure = () => {
      tops = secs.map((s) => s.offsetTop); sizes = secs.map((s) => s.offsetHeight);
      view = pin.offsetHeight;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root.current!); ro.observe(pin);
    const warm = window.setTimeout(() => ["candles", "run", "fight", "pixel", "squire", "knight", "paladin", "ascended", "split", "mark", "duel:hero"].forEach((s, i) => window.setTimeout(() => field.want(s, 700), i * 260)), 1300);
    let lastTier = 0, lastAt = 0, lastStep = 0, lastClosed = 0, beat = 0, clock = 0;

    const tiersAt = (y: number, H: number) => clamp((y - tops[3]!) / Math.max(1, sizes[3]! - H)) * (N - 0.001);
    const undrive = field.drive((W, full): Frame => {
      const y = scrollY, H = view || full;
      let i = 0;
      while (i < tops.length - 1 && y >= tops[i + 1]! - 1) i++;
      const left = i < tops.length - 1 ? tops[i + 1]! - y : Infinity;
      const mix = left < H ? smooth(0.08, 0.9, 1 - left / H) : 0;
      const run = clamp((y - tops[2]! + H * 0.35) / Math.max(1, sizes[2]! - H * 0.75));
      // the fight follows the page, but never faster than the eye: a quick scroll still shows the blow
      const want = clamp((y - tops[4]!) / Math.max(1, sizes[4]! - H)), now = performance.now(), dt = Math.min(0.05, (now - clock) / 1000), was = beat, step = want - beat;
      clock = now;
      beat = field.reduce || Math.abs(y - tops[4]!) > sizes[4]! + H ? want : beat + Math.sign(step) * Math.min(Math.abs(step), dt * (beat > LUNGE - 0.02 && step > 0 ? 0.42 : 1.4));
      const drain = clamp(beat / 0.5), lunge = smooth(LUNGE, BLOW, beat) ** 0.8, shatter = clamp((beat - BLOW) / (1 - BLOW));
      // the DOM follows the same numbers; words fade while the dots change shape, so they never cross
      const near = left / H, late = clamp((near - 0.5) / 0.35).toFixed(2), soon = clamp((0.5 - near) / 0.35).toFixed(2);
      secs.forEach((s, k) => {
        const o = k === i ? late : k === i + 1 ? soon : "1";
        if (s.style.opacity !== o) s.style.opacity = o;
      });
      const nowAt = mix > 0.5 ? i + 1 : i;
      if (nowAt !== lastAt) setAt((lastAt = nowAt));
      const f = tiersAt(y, H), whole = Math.floor(f), nowTier = Math.min(N - 1, Math.floor(f + 0.25));
      if (nowTier !== lastTier) setTier((lastTier = nowTier));
      const nowStep = run < 0.3 ? 0 : run < 0.52 ? 1 : run < 0.97 ? 2 : 3;
      if (nowStep !== lastStep) setStep((lastStep = nowStep));
      const nowClosed = Math.round(closedAt(drain) * 40) / 40, war = placeOf(4, W, H, "");
      if (nowClosed !== lastClosed) setClosed((lastClosed = nowClosed));
      if (fight.current) {
        const o = (1 - smooth(LUNGE - 0.03, LUNGE + 0.04, beat)).toFixed(2);
        if (fight.current.style.opacity !== o) { fight.current.style.opacity = o; fight.current.parentElement!.dataset.beat = lunge > 0.5 ? "blow" : ""; }
      }
      if (was < BLOW && beat >= BLOW && i === 4) field.strike(war.x + HIT.x * war.h, war.y - HIT.y * war.h, war.h * 1.7);
      const duel = { lunge, shatter, march: beat * 0.5, hpB: 1 - 0.3 * clamp(closedAt(drain)) };
      const p2 = placeOf(2, W, H, "");
      if (tag.current && box.current && i > 0 && i < 4) {
        const w = p2.h * RUN_ASPECT, e = equityAt(run);
        box.current.style.cssText = `left:${p2.x - w / 2}px;top:${p2.y - p2.h / 2}px;width:${w}px;height:${p2.h}px`;
        tag.current.style.transform = `translate(${run * w}px,${(0.5 - runY(e)) * p2.h}px)`;
        tag.current.dataset.side = run > 0.8 ? "l" : "r";
        tag.current.firstElementChild!.textContent = `$${Math.round(START * (1 + e)).toLocaleString("en-US")}`;
      }
      const names = PAID_TIER_ORDER as readonly string[];
      if (i === 3 && !mix) {
        const m = smooth(0.62, 1, f - whole), a = placeOf(3, W, H, names[whole]!);
        if (m <= 0 || whole >= N - 1) return { a };
        return { a, b: placeOf(3, W, H, names[whole + 1]!), mix: m };
      }
      const a = i === 4 ? war : placeOf(i, W, H, i === 3 ? names[N - 1]! : names[0]!);
      // past the end of the last scene its words move up, and the pair goes with them
      if (i === secs.length - 1) a.y -= Math.max(0, y - (tops[i]! + sizes[i]! - H));
      const gain = i === 2 || (mix > 0.5 && i === 1) ? 0.06 : i === 4 ? 0.6 : 1, more = i === 4 || (i === 3 && mix) ? duel : {};
      const fire = i === 7 ? 1 : i === 6 ? mix : 0;
      if (!mix) return { a, reveal: run, gain, light: 1, fire, ...more };
      return { a, b: i === 3 ? war : placeOf(i + 1, W, H, names[0]!), mix, reveal: run, gain, fire, ...more };
    });
    return () => { undrive(); ro.disconnect(); clearTimeout(warm); };
  }, []);

  const goTier = (i: number) => {
    const s = document.getElementById("knights")!;
    scrollTo({ top: s.offsetTop + ((i + 0.3) / N) * (s.offsetHeight - s.querySelector<HTMLElement>(".al-pin")!.offsetHeight), behavior: field.reduce ? "auto" : "smooth" });
  };
  const id = PAID_TIER_ORDER[tier]!, spec = t[id];
  const row = (rules?.scaling?.table ?? fallbackScalingTable()).find((r) => r.tier === id);
  const lv = row?.levels ?? [];
  const last = candles?.[candles.length - 1], first = candles?.[0];
  const move = last && first ? last.close / first.open - 1 : 0;
  // the fight is told with a Squire account
  const ex = t.squire, goal = ex.accountSize * c.profitTargetPct, room = ex.accountSize * c.maxDrawdownPct;
  const STEPS = stepsOf(c);

  return (
    <main className="al-land" data-testid="landing" ref={root}>
      <section className="al-sc al-hero" data-scene="top" id="top">
        <div className="al-pin">
          <Still shape="hero" />
          <div className="al-copy">
            <Rise as="h1">{"The First Gamified\nProp Firm\non Solana"}</Rise>
            <p className="al-by">Powered by <img src="/brand/phoenix-mark.png" width={22} height={22} alt="" /> Phoenix</p>
            <Facts />
            <div className="cta-row">
              <Go to="/challenges" testid="cta-challenge">Start your challenge</Go>
              <Go to="/challenges" ghost testid="cta-demo">Free demo</Go>
              <XMarketsButton />
            </div>
          </div>
          <Ticker />
        </div>
      </section>

      <section className="al-sc" style={{ height: "165svh" }} data-scene="prices" id="prices">
        <div className="al-pin al-left">
          <Still shape="candles" />
          <div className="al-copy">
            <Rise>{"Live book\nfills."}</Rise>
            <p className="al-lead">Orders walk the real Phoenix orderbook. Challenges run on simulated accounts. Try the free demo first.</p>
            <Go to="/challenges/markets" ghost>See every market</Go>
          </div>
          <div className="al-quote" data-testid="sol-quote">
            {enough && last ? <><b>SOL</b><span>${px(last.close, "SOL")}</span><em className={move < 0 ? "dn" : "up"}>{move < 0 ? "" : "+"}{(move * 100).toFixed(2)}%</em><small>last {candles!.length} hours, one candle an hour</small></> : <><b>Sample chart</b><small>live candles load here</small></>}
          </div>
        </div>
      </section>

      <section className="al-sc" style={{ height: "360svh" }} data-scene="how" id="how">
        <div className="al-pin al-left">
          <RunStill />
          <div className="al-copy al-steps">
            <p className="al-count" aria-hidden>{STEPS.slice(1).map((_, i) => <i key={i} className={i < step ? "on" : ""} />)}<span>Example run</span></p>
            {STEPS.map(([h, p], i) => <div key={i} className={`al-step ${i === step ? "on" : i < step ? "past" : ""}`} aria-hidden={i !== step}><h2>{h}</h2><p className="al-lead">{p}</p></div>)}
          </div>
          <div className={`al-run ${at === 2 ? "on" : ""}`} ref={box} aria-hidden>
            <span className="al-run-t" style={{ top: `${(0.5 - runY(c.profitTargetPct)) * 100}%` }}>Target +{pct(c.profitTargetPct, 0)}</span>
            <span className="al-run-z" style={{ top: `${(0.5 - runY(0)) * 100}%` }}>Start</span>
            <span className="al-run-f" style={{ top: `${(0.5 - runY(-c.maxDrawdownPct)) * 100}%` }}>Floor -{pct(c.maxDrawdownPct, 0)}</span>
            <div className="al-run-tag" ref={tag}><b /><i /></div>
          </div>
        </div>
      </section>

      <section className="al-sc" style={{ height: `${120 + N * 75}svh` }} data-scene="knights" id="knights">
        <div className="al-pin al-tiers">
          <Still shape={shapeOfTier(id)} />
          <div className="al-pick">
            <Rise>{"Pick your trial."}</Rise>
            <div role="tablist" aria-label="Challenge size">
              {PAID_TIER_ORDER.map((k, i) => <button key={k} type="button" role="tab" aria-selected={i === tier} className={i === tier ? "on" : ""} onClick={() => goTier(i)}><b>{t[k].name}</b><span>{usd(t[k].fee)}</span></button>)}
            </div>
          </div>
          <div className="al-spec" aria-live="polite">
            <p className="al-size"><Figure value={usd(spec.accountSize)} /><span>{spec.name} Trial</span></p>
            <dl>
              <div><dt>Profit target</dt><dd>{usd(spec.accountSize * c.profitTargetPct)}</dd></div>
              <div><dt>Daily loss</dt><dd>{usd(spec.accountSize * c.dailyLossPct)}</dd></div>
              <div><dt>Max drawdown</dt><dd>{usd(spec.accountSize * c.maxDrawdownPct)}</dd></div>
              <div><dt>After you pass</dt><dd>{lv.length > 1 ? `grows to ${kfmt(lv[lv.length - 1]!.size)}` : `funded at ${kfmt(spec.accountSize)}`}</dd></div>
            </dl>
            <Go to={`/challenges?tier=${id}`}>{waitlist.has(id) ? "Join the waitlist" : `Start for ${usd(spec.fee)}`}</Go>
            <small>Same rules at every size. Pay the fee in USDC.</small>
          </div>
        </div>
      </section>

      <section className="al-sc" style={{ height: "480svh" }} data-scene="boss" id="boss">
        <div className="al-pin al-bossy">
          <Still shape="phoenix" />
          <Still shape="strike" className="al-img-strike" />
          <div className="al-copy" ref={fight}>
            <Rise>{"Your PnL\nis *the *sword."}</Rise>
            <p className="al-lead">Profit chips the boss. Losses hurt your knight.</p>
            <div className="al-hp">
              <div><b>The Phoenix</b><span>{usd(goal * (1 - closed))} to go</span></div>
              <DotBar value={Math.min(1, 1 - closed)} n={40} hot label="The Phoenix, health" />
              <div><b>Your knight</b><span>{usd(room + goal * closed)} until it falls</span></div>
              <DotBar value={Math.min(1, 1 + (goal * closed) / room)} n={40} label="Your knight, health" />
              <small>Example: a {usd(ex.accountSize)} account with {usd(Math.abs(goal * closed))} of closed {closed < 0 ? "loss" : "profit"}.</small>
            </div>
          </div>
        </div>
      </section>

      <section className="al-sc" style={{ height: "170svh" }} data-scene="payouts" id="payouts">
        <div className="al-pin al-keep">
          <Still shape="split" />
          <div className="al-copy">
            <Rise>{"Win it. Withdraw it."}</Rise>
            <ul>
              <li><b>USDC</b><span>Funded traders keep {pct(c.profitSplit, 0)} of profit, paid in USDC.</span></li>
              <li><b>{usd(c.minPayoutUsd)}</b><span>Smallest payout.</span></li>
              <li><b>+{pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)}</b><span>Make it on your funded account and take a payout to level up.</span></li>
            </ul>
            <Go to="/verify" ghost>See all payouts</Go>
          </div>
        </div>
      </section>

      <section className="al-sc al-faq" data-scene="faq" id="faq">
        <Rise>{"Questions."}</Rise>
        <div className="al-qa">
          <Questions />
        </div>
      </section>

      <section className="al-sc" style={{ height: "135svh" }} data-scene="go" id="go">
        <div className="al-pin al-final">
          <Still shape="duel:hero" />
          <div className="al-copy">
            <Rise>{"Slay the *Phoenix."}</Rise>
            <div className="cta-row">
              <Go to="/challenges">Start a challenge</Go>
              <Go to="/challenges" ghost>Free demo</Go>
              <XMarketsButton />
            </div>
          </div>
        </div>
      </section>

      <nav className="al-rail" aria-label="Scenes">{SCENES.map(([h, l], i) => <a key={h} href={`#${h}`} className={i === at ? "on" : ""} aria-label={l}><span>{l}</span></a>)}</nav>
    </main>
  );
}

/** The example run as a plain line, for when the dots cannot run. */
function RunStill() {
  const pts = Array.from({ length: 80 }, (_, i) => `${i * 2.15},${(0.5 - runY(equityAt(i / 79))) * 100}`).join(" ");
  return <span className="al-img" aria-hidden><svg viewBox="0 0 172 100"><path d={`M0 ${(0.5 - runY(0.1)) * 100}H172`} stroke="#f4f4f6" strokeWidth=".8" strokeDasharray=".8 1.6" /><path d={`M0 ${(0.5 - runY(-0.06)) * 100}H172`} stroke="#ff8a3d" strokeWidth=".8" strokeDasharray=".8 1.6" /><polyline points={pts} fill="none" stroke="#f4f4f6" strokeWidth="1.4" /></svg></span>;
}
