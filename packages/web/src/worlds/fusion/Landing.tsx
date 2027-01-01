import { useEffect, useRef, useState } from "react";
import { COMMON_RULES, PAID_TIER_ORDER, TIERS } from "@garuda/rules";
import { XMarketsButton } from "../../components/XMarkets";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/hooks";
import { fallbackScalingTable } from "../../lib/knight";
import { pct, px, usd } from "../../lib/format";
import { useSession } from "../../lib/session";
import { field, type Frame, type Place } from "./field";
import { equityAt, HIT, RUN_ASPECT, runY } from "./shapes";
import { DotBar, Figure, Go, Rise, Still, Ticker, shapeOfTier } from "./kit";

const FALLBACK = { pixel_knight: TIERS.pixel_knight, squire: TIERS.squire, knight: TIERS.knight, paladin: TIERS.paladin, ascended: TIERS.ascended };
const START = 10_000; // the example account on this page: the Knight size
const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const kfmt = (n: number) => `$${n % 1000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)}k`;
const SCENES = [["top", "Start"], ["prices", "Markets"], ["how", "How it works"], ["knights", "Knights"], ["boss", "The boss"], ["payouts", "Payouts"], ["faq", "FAQ"], ["go", "Begin"]] as const;
const N = PAID_TIER_ORDER.length;
const small = (W: number) => W < 821;

/* The fight, along its own scroll: the bars, the lunge, the blow, the fall. */
const LUNGE = 0.53, BLOW = 0.67;
/** Closed result of the example account, as a share of its target: one lost trade, then four won ones. */
const TRADES: [number, number][] = [[0, 0], [0.06, 0], [0.12, -0.2], [0.24, -0.2], [0.3, 0.1], [0.44, 0.1], [0.5, 0.4], [0.63, 0.4], [0.69, 0.75], [0.88, 0.75], [0.94, 1]];
const closedAt = (v: number) => { let i = 1; while (i < TRADES.length - 1 && TRADES[i]![0] < v) i++; const [a, p] = TRADES[i - 1]!, [b, q] = TRADES[i]!; return p + (q - p) * smooth(a, b, v); };

/** Where a scene's picture sits in the window. */
/** On a phone: the free band of each scene, from the header down to its words. Measured, so a picture never meets the text on any screen. */
const ROOM: [words: string, from: number][] = [[".al-copy", 64], [".al-copy", 104], [".al-steps", 84], [".al-pick>div", 94], [".al-copy", 66], [".al-copy", 66], ["", 0], [".al-copy", 66]];
let rooms: { top: number; h: number }[] = [];

function placeOf(i: number, W: number, H: number, tier: string): Place {
  const m = small(W);
  const at = (shape: string, x: number, y: number, h: number, turn = 0, tilt = 0): Place => ({ shape, x: x * W, y: y * H, h, turn, tilt });
  const free = m ? rooms[i] : undefined;
  if (free && i !== 6) {
    /** As large as the band and the width allow, in the middle of the band or not further than `gap` from the words. */
    const fit = (shape: string, most: number, fill = 1, turn = 0, tilt = 0, x = 0.5, gap = 999): Place => {
      const h = Math.max(60, Math.min(free.h * fill, most));
      return at(shape, x, (free.top + free.h - h / 2 - Math.min(gap, (free.h - h) / 2)) / H, h, turn, tilt);
    };
    switch (i) {
      case 0: return fit("hero", W * 1.1, 1.06);
      case 1: return fit("candles", W * 0.43, 0.95, -0.4, 0.14, 0.48);
      case 2: return fit("run", (W * 0.86) / RUN_ASPECT, 0.86);
      case 3: return fit(shapeOfTier(tier), W * (tier === "pixel_knight" ? 1.05 : tier === "paladin" ? 0.88 : 0.95), 0.98);
      case 4: return fit("fight", W * 0.62, 0.92);
      case 5: return fit("split", W * 0.4, 0.9, -0.1, 0, 0.49);
      default: return fit("duel:hero", W * 0.4, 0.86, 0, 0, 0.48, 18);
    }
  }
  switch (i) {
    case 0: return m ? at("hero", 0.5, 0.275, Math.min(H * 0.385, W * 0.98)) : at("hero", 0.715, 0.565, Math.min(H * 0.99, W * 0.52), -0.1);
    case 1: return m ? at("candles", 0.48, 0.32, W * 0.43, -0.4, 0.14) : at("candles", 0.65, 0.46, Math.min(H * 0.62, W * 0.3), -0.46, 0.14);
    case 2: return m ? at("run", 0.5, 0.36, (W * 0.86) / RUN_ASPECT) : at("run", 0.655, 0.53, Math.min(H * 0.62, (W * 0.54) / RUN_ASPECT));
    case 3: return m ? at(shapeOfTier(tier), 0.5, ((H - 295) / 2 + (tier === "paladin" ? 8 : 0)) / H, Math.min(H - 420, W * 0.95) * (tier === "pixel_knight" ? 0.9 : tier === "paladin" ? 0.86 : 1)) : at(shapeOfTier(tier), 0.52, 0.55, Math.min(H * 0.84, W * 0.42));
    case 4: return m ? at("fight", 0.5, 0.265, W * 0.62) : at("fight", 0.755, 0.545, Math.min(H * 0.96, W * 0.5));
    case 5: return m ? at("split", 0.49, 0.33, W * 0.4, -0.1) : at("split", 0.5, 0.36, Math.min(H * 0.62, W * 0.36), -0.12);
    case 6: return m ? at("dust", 0.5, 0.5, H) : at("mark", 0.19, 0.69, H * 0.42, 0.35);
    default: return m ? at("duel:hero", 0.48, 0.4, W * 0.4) : at("duel:hero", 0.485, 0.37, Math.min(H * 0.55, W * 0.36));
  }
}

export function Landing() {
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
      // a phone's canvas is taller than what is seen while the address bar shows: scenes are laid out in the seen part
      view = pin.offsetHeight;
      rooms = secs.map((s, k) => {
        const [words, top] = ROOM[k]!, e = words ? s.querySelector(words) : null, box = s.querySelector(".al-pin");
        return { top, h: e && box ? e.getBoundingClientRect().top - box.getBoundingClientRect().top - top - 8 : 0 };
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root.current!); ro.observe(pin); root.current!.querySelectorAll(".al-copy").forEach((e) => ro.observe(e));
    void document.fonts?.ready.then(measure);
    const warm = window.setTimeout(() => ["candles", "run", "fight", "pixel", "squire", "knight", "paladin", "ascended", "split", "mark", "duel:hero"].forEach((s, i) => window.setTimeout(() => field.want(s, small(innerWidth) ? 200 : 700), i * 260)), 1300);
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
      // on a phone the picture sits above its words, so it leaves with them
      const lift = (p: Place, by: number): Place => (small(W) && left < H ? { ...p, y: p.y + by } : p);
      const nowAt = mix > 0.5 ? i + 1 : i;
      if (nowAt !== lastAt) setAt((lastAt = nowAt));
      const f = tiersAt(y, H), whole = Math.floor(f), nowTier = Math.min(N - 1, Math.floor(f + 0.25));
      if (nowTier !== lastTier) setTier((lastTier = nowTier));
      const nowStep = run < 0.3 ? 0 : run < 0.52 ? 1 : run < 0.97 ? 2 : 3;
      if (nowStep !== lastStep) setStep((lastStep = nowStep));
      const nowClosed = Math.round(closedAt(drain) * 40) / 40, war = lift(placeOf(4, W, H, ""), i === 3 ? left : 0);
      if (nowClosed !== lastClosed) setClosed((lastClosed = nowClosed));
      if (fight.current) {
        const o = (1 - smooth(LUNGE - 0.03, LUNGE + 0.04, beat)).toFixed(2);
        if (fight.current.style.opacity !== o) { fight.current.style.opacity = o; fight.current.parentElement!.dataset.beat = lunge > 0.5 ? "blow" : ""; }
      }
      // on a phone the fight takes the whole window once the words are gone
      const wide = smooth(LUNGE - 0.02, BLOW - 0.04, beat);
      if (small(W)) { war.y += wide * H * 0.19; war.x += wide * W * 0.18; war.h *= 1 + wide * 0.12; }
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
      const a = i === 4 ? war : lift(placeOf(i, W, H, i === 3 ? names[N - 1]! : names[0]!), left - H);
      // past the end of the last scene its words move up, and the pair goes with them
      if (i === secs.length - 1) a.y -= Math.max(0, y - (tops[i]! + sizes[i]! - H));
      const gain = i === 2 || (mix > 0.5 && i === 1) ? 0.06 : i === 4 ? 0.6 : 1, more = i === 4 || (i === 3 && mix) ? duel : {};
      const fire = i === 7 ? 1 : i === 6 ? mix : 0;
      if (!mix) return { a, reveal: run, gain, light: 1, fire, ...more };
      return { a, b: i === 3 ? war : lift(placeOf(i + 1, W, H, names[0]!), left), mix, reveal: run, gain, fire, ...more };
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
  const STEPS: [string, string][] = [
    ["Pay once. Get an account.", `The fee is ${usd(t.pixel_knight.fee)} to ${usd(t.ascended.fee)}, paid in USDC. This example starts with ${usd(START)} of practice money.`],
    ["Bad days happen.", `Lose ${pct(c.dailyLossPct, 0)} in one day and trading pauses until 00:00 UTC. The account stays alive.`],
    ["Stay above the floor.", `It never moves: ${pct(c.maxDrawdownPct, 0)} below your start. Touch it and the challenge ends. There is no time limit.`],
    [`Reach ${pct(c.profitTargetPct, 0)}. You pass.`, `Trade on at least ${c.minTradingDays} days, close your positions, and claim your funded account.`],
  ];

  return (
    <main className="al-land" data-testid="landing" ref={root}>
      <section className="al-sc al-hero" data-scene="top" id="top">
        <div className="al-pin">
          <Still shape="hero" />
          <div className="al-copy">
            <Rise as="h1">{"The first\nprop firm\non Solana."}</Rise>
            <p className="al-lead">Pay once, from <b>{usd(t.pixel_knight.fee)}</b>. Make <b>{pct(c.profitTargetPct, 0)}</b> on a practice account. Then trade ours and keep <b>{pct(c.profitSplit, 0)}</b> of the profit.</p>
            <div className="cta-row">
              <Go to="/challenges" testid="cta-challenge">Start your challenge</Go>
              <Go to="/challenges" ghost testid="cta-demo">Free demo</Go>
              <XMarketsButton />
            </div>
            <p className="al-by">Powered by <img src="/brand/phoenix-mark.png" width={18} height={18} alt="" /> Phoenix</p>
          </div>
          <Ticker />
        </div>
      </section>

      <section className="al-sc" style={{ height: "165svh" }} data-scene="prices" id="prices">
        <div className="al-pin al-left">
          <Still shape="candles" />
          <div className="al-copy">
            <Rise>{"Real prices.\nPractice\nmoney."}</Rise>
            <p className="al-lead">You trade the live Phoenix order book: crypto, stocks, gold, currencies. Your orders fill at real prices. The account is simulated.</p>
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
            <p className="al-count" aria-hidden>{STEPS.map((_, i) => <i key={i} className={i <= step ? "on" : ""} />)}<span>Example run</span></p>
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
            <Rise>{"Pick your knight."}</Rise>
            <div role="tablist" aria-label="Challenge size">
              {PAID_TIER_ORDER.map((k, i) => <button key={k} type="button" role="tab" aria-selected={i === tier} className={i === tier ? "on" : ""} onClick={() => goTier(i)}><b>{t[k].name}</b><span>{usd(t[k].fee)}</span></button>)}
            </div>
          </div>
          <div className="al-spec" aria-live="polite">
            <p className="al-size"><Figure value={usd(spec.accountSize)} /><span>{spec.name} account</span></p>
            <dl>
              <div><dt>Win</dt><dd>{usd(spec.accountSize * c.profitTargetPct)}</dd></div>
              <div><dt>Most you can lose in a day</dt><dd>{usd(spec.accountSize * c.dailyLossPct)}</dd></div>
              <div><dt>Most you can lose in total</dt><dd>{usd(spec.accountSize * c.maxDrawdownPct)}</dd></div>
              <div><dt>After you pass</dt><dd>{lv.length > 1 ? `grows to ${kfmt(lv[lv.length - 1]!.size)}` : `funded at ${kfmt(spec.accountSize)}`}</dd></div>
            </dl>
            <Go to={`/challenges?tier=${id}`}>{waitlist.has(id) ? "Join the waitlist" : `Start for ${usd(spec.fee)}`}</Go>
            <small>One payment. No monthly fee.</small>
          </div>
        </div>
      </section>

      <section className="al-sc" style={{ height: "480svh" }} data-scene="boss" id="boss">
        <div className="al-pin al-bossy">
          <Still shape="phoenix" />
          <Still shape="strike" className="al-img-strike" />
          <div className="al-copy" ref={fight}>
            <Rise>{"Beat *the *boss."}</Rise>
            <p className="al-lead">The market is the Phoenix. Closed profit takes its health. Losses hurt your knight.</p>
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
            <Rise>{"of the profit is yours."}</Rise>
            <ul>
              <li><b>USDC</b><span>sent to your wallet on Solana</span></li>
              <li><b>{usd(c.minPayoutUsd)}</b><span>is enough to ask for a payout</span></li>
              <li><b>+{pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)}</b><span>and one payout levels your knight up to a bigger account</span></li>
            </ul>
            <Go to="/verify" ghost>See all payouts</Go>
          </div>
        </div>
      </section>

      <section className="al-sc al-faq" data-scene="faq" id="faq">
        <Rise>{"Good\nquestions."}</Rise>
        <div className="al-qa">
          <details open><summary>What is Garuda?</summary><p>A prop trading firm on Phoenix perps that plays like a game. Pass a challenge on a practice account, then trade a funded one.</p></details>
          <details><summary>When do I get funded?</summary><p>Close {pct(c.profitTargetPct, 0)} of profit, have no open positions, and trade on at least {c.minTradingDays} days. Squire, Knight, Paladin and Ascended also keep the best day under half of the profit. Pixel Knight has no best-day rule. Then claim and pass a risk review of about one business day. No identity documents are required.</p></details>
          <details><summary>What if I fail?</summary><p>Hitting the {pct(c.dailyLossPct, 0)} daily loss closes your positions and pauses trading until 00:00 UTC. Hitting the {pct(c.maxDrawdownPct, 0)} floor wounds the knight. Revive it at {pct(rules?.revive.discount ?? 0.2, 0)} off and try again.</p></details>
          <details><summary>What does the knight do?</summary><p>Every paid challenge comes with a knight of that size. Squire, Knight, Paladin and Ascended grow with your funded account. Pixel Knight stays a {usd(t.pixel_knight.accountSize)} account. Rarity is only a look.</p></details>
          <details><summary>How do I level up?</summary><p>On a funded Squire, Knight or Paladin, make {pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)} of the account size in closed profit and get one payout paid. The account grows to the next level and the limits grow with it. Ascended is a single {usd(t.ascended.accountSize)} level.</p></details>
          <details><summary>How do payouts work?</summary><p>Funded accounts keep {pct(c.profitSplit, 0)} of profit, paid in USDC.</p></details>
          <details><summary>Is this real money?</summary><p>Challenge accounts are simulated and fill against the live Phoenix order book. The fee is real and is paid in USDC.</p></details>
        </div>
      </section>

      <section className="al-sc" style={{ height: "135svh" }} data-scene="go" id="go">
        <div className="al-pin al-final">
          <Still shape="duel:hero" />
          <div className="al-copy">
            <Rise>{"Face the *Phoenix."}</Rise>
            <div className="cta-row">
              <Go to="/challenges">Start from {usd(t.pixel_knight.fee)}</Go>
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
