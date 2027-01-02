import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { usePoll } from "../lib/hooks";
import { useSession } from "../lib/session";
import { COMMON_RULES, PAID_TIER_ORDER, TIERS } from "@garuda/rules";
import { LEVELS, artKey, fallbackScalingTable } from "../lib/knight";
import { pct, usd } from "../lib/format";
import { XMarketsButton } from "../components/XMarkets";
import { HeroFx } from "../components/HeroFx";
import { DotNumber } from "../components/DotNumber";
import { useReveal } from "../lib/reveal";

/** Pure black, like Pilot: the knights are white dots on transparency, so there is no artwork edge to match. */
const LANDING_INK = "#000";

/** Used until /rules answers, so the landing page never depends on the API being up. */
const FALLBACK = {
  common: COMMON_RULES,
  tiers: { pixel_knight: TIERS.pixel_knight, squire: TIERS.squire, knight: TIERS.knight, paladin: TIERS.paladin, ascended: TIERS.ascended },
};
const kfmt = (n: number) => `$${n % 1000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)}k`;
const SUB = ["Lv.3 graduates to Knight", "Lv.3 graduates to Paladin", "Lv.3 graduates to Ascended", "Max level at $25K"];

export function Landing() {
  const { rules } = useSession();
  const c = rules?.common ?? FALLBACK.common;
  const t = rules?.tiers ?? FALLBACK.tiers;
  const paid = PAID_TIER_ORDER.map((tier) => ({ tier, art: artKey(tier), ...t[tier] }));
  const waitlist = new Set<string>(usePoll(() => api.launch(), 60_000, "launch-home", true, "launch").data?.waitlist ?? []);
  const page = useRef<HTMLElement>(null);
  // A shared /#faq link: the browser looked for the section before React drew it.
  useEffect(() => {
    if (window.location.hash.length > 1) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, []);
  // phone: the tier cards are a swipe row with page dots under it
  const tiersRow = useRef<HTMLDivElement>(null);
  const [tierAt, setTierAt] = useState(0);
  const onTiersScroll = () => {
    const row = tiersRow.current;
    if (!row) return;
    const cards = [...row.children] as HTMLElement[];
    const mid = row.scrollLeft + row.clientWidth / 2;
    let best = 0;
    cards.forEach((c, i) => { if (Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid) < Math.abs(cards[best]!.offsetLeft + cards[best]!.offsetWidth / 2 - mid)) best = i; });
    setTierAt(best);
  };
  const goTier = (i: number) => {
    const row = tiersRow.current, card = row?.children[i] as HTMLElement | undefined;
    if (row && card) row.scrollTo({ left: card.offsetLeft - (row.clientWidth - card.offsetWidth) / 2, behavior: "smooth" });
  };
  // what rises into view as you scroll (styles in landing-dots.css)
  useReveal(page, ".hero-copy > *, .strip > div, .s-head, .step, .tier, .fine, .stairs, .pay-big, .feed-row, .trust > div, .faq-grid > div > .eyebrow, .faq-grid h2, .faq details, .final h2, .final .cta-row");

  // the knight appears whole: once the picture is decoded and the headline has its face (it would move the knight)
  const hero = useRef<HTMLImageElement>(null);
  const [heroReady, setHeroReady] = useState(false);
  useEffect(() => {
    let live = true;
    const face = Promise.race([document.fonts?.load('40px "Geist Pixel Circle"'), new Promise((r) => setTimeout(r, 2500))]);
    Promise.allSettled([hero.current?.decode(), face]).then(() => { if (live) setHeroReady(true); });
    return () => { live = false; };
  }, []);

  // Match document chrome to the hero artwork so the dotted knight has no visible page card edge.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("landing-skin");
    root.style.setProperty("--landing-ink", LANDING_INK);
    return () => {
      root.classList.remove("landing-skin");
      root.style.removeProperty("--landing-ink");
    };
  }, []);

  return (
    <main className="pg-landing" data-testid="landing" ref={page}>
      <header className="hero">
        <div className="hero-copy">
          <h1 className="hero-headline">
            The First Prop Firm on Solana,
            <span className="powered-by">
              powered by{" "}
              <img
                className="phoenix-mark"
                src="/brand/phoenix-mark.png"
                width={44}
                height={44}
                alt="Phoenix"
                decoding="async"
              />
            </span>
          </h1>
          <div className="cta-row">
            <Link className="btn btn-fire" to="/challenges" data-testid="cta-challenge">Start your challenge</Link>
            <XMarketsButton />
          </div>
        </div>
        <div className={`hero-art${heroReady ? " ready" : ""}`}>
          <img
            ref={hero}
            className="hero-knight"
            src="/art/landing/hero-knight.webp"
            alt="Dotted Garuda knight"
            width={879}
            height={879}
            fetchPriority="high"
            decoding="async"
          />
          {heroReady && <HeroFx src="/art/landing/hero-eyes.png" imgClass="hero-knight" />}
        </div>
      </header>

      <div className="strip rv">
        <div><b><DotNumber value={pct(c.profitSplit, 0)} /></b><span>Profit split</span></div>
        <div><b>USDC</b><span>Fees</span></div>
        <div><b><DotNumber value={usd(t.pixel_knight.fee)} /></b><span>Challenges from</span></div>
        <div><b><DotNumber value={kfmt(t.ascended.accountSize)} /></b><span>Largest account</span></div>
      </div>

      <section className="s wrap" id="how">
        <div className="s-head rv">
          <div><div className="eyebrow">How it works</div><h2>Three steps.<br />One boss.</h2></div>
          <p className="lead">Pay once. Trade live Phoenix markets. Your PnL is the sword.</p>
        </div>
        <div className="steps">
          <article className="step rv">
            <div className="art">
              <img className="knight knight-fill" src="/art/cards/1.png" alt="" draggable={false} />
            </div>
            <div className="step-body"><span className="step-n">01</span><h3>Open your account</h3><p>Every paid challenge opens your challenge account, with your knight.</p></div>
          </article>
          <article className="step rv">
            <div className="art">
              <img className="knight knight-fill" src="/art/nft/2.png" alt="" draggable={false} />
            </div>
            <div className="step-body"><span className="step-n">02</span><h3>Tame the <span className="phx">Phoenix</span></h3><p>Profit chips the boss. Losses hurt your knight.</p></div>
          </article>
          <article className="step rv">
            <div className="art">
              <img className="knight knight-fill" src="/art/landing/hero-knight.webp" alt="" draggable={false} />
            </div>
            <div className="step-body"><span className="step-n">03</span><h3>Ascend, get funded</h3><p>Bank {pct(c.profitTargetPct, 0)} in closed profit over at least 3 trading days inside the limits, then claim a funded account.</p></div>
          </article>
        </div>
      </section>

      <section className="s wrap" id="trials">
        <div className="s-head rv">
          <div><div className="eyebrow">Challenges</div><h2>Pick your trial.</h2></div>
          <p className="lead">Same rules at every size. Pay the fee in USDC.</p>
        </div>
        <div className="tiers rv" ref={tiersRow} onScroll={onTiersScroll}>
          {paid.map((p) => (
            <article className="tier" data-lv={p.art} key={p.tier}>
              <div className="tier-art"><img className="knight knight-fill" src={`/art/cards/${p.art}.png`} alt="" draggable={false} /></div>
              <div className="tier-name">{p.name} Trial</div>
              <div className="tier-size"><DotNumber value={kfmt(p.accountSize)} /><span>account</span></div>
              <dl>
                <div><dt>Profit target</dt><dd>{pct(c.profitTargetPct, 0)}</dd></div>
                <div><dt>Daily loss</dt><dd>{pct(c.dailyLossPct, 0)}</dd></div>
                <div><dt>Max drawdown</dt><dd>{pct(c.maxDrawdownPct, 0)}</dd></div>
                <div><dt>Profit split</dt><dd className="hot">{pct(c.profitSplit, 0)}</dd></div>
              </dl>
              <div className="tier-foot">
                <div className="fee"><span>Fee</span><b><DotNumber value={usd(p.fee)} /></b></div>
                <Link className="btn btn-ghost" to={`/challenges?tier=${p.tier}`}>{waitlist.has(p.tier) ? "Join waitlist" : "Start"}</Link>
              </div>
            </article>
          ))}
        </div>
        <div className="tier-dots" role="tablist" aria-label="Challenge tiers">
          {paid.map((p, i) => (
            <button key={p.tier} type="button" role="tab" aria-selected={i === tierAt} aria-label={`${p.name} Trial`} className={i === tierAt ? "on" : ""} onClick={() => goTier(i)} />
          ))}
        </div>
        <div className="fine rv">Challenges run on simulated accounts against the live Phoenix orderbook. Try the free demo first.</div>
      </section>

      <section className="s wrap" id="knights">
        <div className="s-head rv">
          <div><div className="eyebrow">Knights</div><h2>Scale your<br />funded account.</h2></div>
          <p className="lead">Make {pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)} of your account size and take a payout to level up. Lose and your knight is wounded.</p>
        </div>
        <div className="stairs rv">
          {LEVELS.map((l, i) => {
            const row = (rules?.scaling?.table ?? fallbackScalingTable()).find((r) => r.tier === l.tier);
            const n = row?.levels.length ?? 3;
            const first = row?.levels[0]?.size ?? 0;
            const last = row?.levels[n - 1]?.size ?? first;
            const range = n > 1 ? `Lv.1 to ${n} · ${kfmt(first)} to ${kfmt(last)}` : `Lv.1 · ${kfmt(first)}`;
            return (
            <div className="lvl" style={{ ["--i" as string]: i }} key={l.tier}>
              <div className="lvl-art">
                <img className="knight knight-fill" src={`/art/cards/${l.level}.png`} alt="" draggable={false} />
              </div>
              <div className="lvl-meta"><span className="mono">{range}</span><h3>{l.name}</h3><p>{SUB[i]}</p></div>
            </div>
            );
          })}
        </div>
      </section>

      <section className="s wrap" id="payouts">
        <div className="s-head rv">
          <div><div className="eyebrow">Payouts</div><h2>Win it.<br />Withdraw it.</h2></div>
          <p className="lead">Funded traders keep {pct(c.profitSplit, 0)} of profit, paid in USDC.</p>
        </div>
        <div className="pay rv">
          <div className="pay-big"><div className="num"><DotNumber value={String(Math.round(c.profitSplit * 100))} /><sup>%</sup></div><p>of every profit goes to you.</p></div>
          <div className="pay-right">
            <div className="feed">
              <div className="feed-row"><div className="ic" aria-hidden>%</div><div><strong>Profit target</strong><small>To pass the evaluation</small></div><span className="amt">{pct(c.profitTargetPct, 0)}</span></div>
              <div className="feed-row"><div className="ic" aria-hidden>&minus;</div><div><strong>Daily loss limit</strong><small>Soft lock for 24 hours from the hit. Account stays alive.</small></div><span className="amt">{pct(c.dailyLossPct, 0)}</span></div>
              <div className="feed-row"><div className="ic" aria-hidden>/</div><div><strong>Max drawdown</strong><small>Static hard breach, from the starting balance</small></div><span className="amt">{pct(c.maxDrawdownPct, 0)}</span></div>
            </div>
            <div className="trust">
              <div><i aria-hidden>=</i><b>Plain numbers</b><span>Real PnL and limits, always visible.</span></div>
              <div><i aria-hidden>&lt;</i><b>Live book fills</b><span>Orders walk the real Phoenix orderbook.</span></div>
              <div><i aria-hidden>*</i><b>Onchain knights</b><span>Tier, level and status live on Solana.</span></div>
              <div><i aria-hidden>!</i><b>Auto risk limits</b><span>Daily loss locks the day. Max drawdown ends the account.</span></div>
            </div>
          </div>
        </div>
      </section>

      <section className="s wrap" id="faq">
        <div className="faq-grid">
          <div className="rv"><div className="eyebrow">FAQ</div><h2>Questions.</h2></div>
          <div className="faq rv">
            <details open><summary>What is Garuda?</summary><p>A gamified prop firm on Phoenix perps. Trade a challenge, fight the Phoenix, get funded.</p></details>
            <details><summary>When do I get funded?</summary><p>Bank {pct(c.profitTargetPct, 0)} in closed profit, end flat, and trade on at least 3 days. Squire, Knight, Paladin and Ascended also keep the best day under half of profit. Pixel Knight has no best-day rule. Then claim and pass a risk review of about one business day. No identity documents are required.</p></details>
            <details><summary>What does the knight do?</summary><p>Every paid challenge opens your challenge account with a knight of that tier. Squire, Knight, Paladin and Ascended track a funded level and graduate with new art. Pixel Knight stays a $1,000 account. Rarity is cosmetic only.</p></details>
            <details><summary>How do I level up?</summary><p>On a funded Squire, Knight or Paladin, make {pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)} of the current size in closed profit and get one payout paid. The account grows to the next level and the limits follow. Squire Lv.3 graduates to Knight Lv.1. Ascended is a single $25K level. Pixel Knight does not level up.</p></details>
            <details><summary>What if I fail?</summary><p>Hitting the {pct(c.dailyLossPct, 0)} daily loss flattens positions and pauses new opens for 24 hours from that moment. Hitting the {pct(c.maxDrawdownPct, 0)} max drawdown wounds the knight. Revive it at {pct(rules?.revive.discount ?? 0.2, 0)} off and retry.</p></details>
            <details><summary>How do payouts work?</summary><p>Funded accounts keep {pct(c.profitSplit, 0)} of profit, paid in USDC.</p></details>
            <details><summary>Is this real money?</summary><p>Challenge accounts are simulated and fill against the live Phoenix orderbook. Challenge fees are paid in USDC.</p></details>
          </div>
        </div>
      </section>

      <section className="final">
        <h2 className="rv">Face the<br /><span className="phx">Phoenix</span>.</h2>
        <div className="cta-row rv">
          <Link className="btn btn-fire" to="/challenges">Start a challenge</Link>
          <XMarketsButton />
          <span className="cta-note">From <b>{usd(t.pixel_knight.fee)}</b></span>
        </div>
      </section>
    </main>
  );
}
