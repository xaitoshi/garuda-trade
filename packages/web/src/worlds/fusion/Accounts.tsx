import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../../lib/api";
import { accountStatus } from "../../lib/accountStatus";
import { activityLines } from "../../lib/activity";
import { FILTERS, groupKnights, matches, type Filter, type KnightCard } from "../../lib/barracks";
import type { Ceremony } from "../../lib/ceremony";
import { dayLabel, pctSigned, usd, usdSigned } from "../../lib/format";
import { usePoll } from "../../lib/hooks";
import { knightView, tierDisplayName } from "../../lib/knight";
import { useSession } from "../../lib/session";
import { CeremonyOverlay } from "../../components/Ceremony";
import { Gate } from "../../components/Gate";
import { requirements } from "../../components/PathToFunded";
import { field } from "./field";
import { DotBar, Figure, Go, Stage, shapeOfTier } from "./kit";

export function Accounts() {
  const { signedIn, restoring } = useSession();
  return (
    <div className={signedIn || restoring ? "" : "al-guest"}>
      {!signedIn && !restoring && <Stage className="al-guest-art" shape="duel:hero" />}
      <Gate note="Sign in to see your accounts." loading={<Wait />}><View /></Gate>
    </div>
  );
}

function Wait({ slow }: { slow?: boolean }) {
  return <main className="pg-barracks al-acc" aria-busy="true"><div className="ac-hd"><h1 className="pt">Accounts</h1></div><div className="al-wait"><Stage shape="mark" light={0.7} scale={0.7} /><p>{slow ? "This is slow, trying again..." : "Loading your accounts..."}</p></div></main>;
}

function View() {
  const { id } = useParams();
  const nav = useNavigate();
  const list = usePoll(() => api.challenges(), 8000, "barracks", true, "challenges");
  const [filter, setFilter] = useState<Filter>("all");
  const cards = groupKnights(list.data ?? []);
  const shown = cards.filter((k) => matches(k, filter));
  const sel = cards.find((k) => k.c.id === id || k.key === id) ?? shown[0] ?? cards[0];
  if (!list.data) return <Wait slow={Boolean(list.error)} />;
  if (!sel) {
    return (
      <main className="pg-barracks al-acc al-none">
        <Stage shape="duel:hero" />
        <h1 className="pt">No accounts yet</h1>
        <p className="mute">Start with the free demo, or pick a challenge to earn a funded account.</p>
        <Go to="/challenges">See challenges</Go>
      </main>
    );
  }
  return (
    <main className="pg-barracks al-acc" data-testid="barracks">
      <div className="ac-hd">
        <h1 className="pt">Accounts</h1>
        {cards.length > 3 && (
          <div className="flt al-words">
            {FILTERS.filter((f) => f === "all" || f === filter || cards.some((k) => matches(k, f))).map((f) => <button key={f} className={`chip ${f === filter ? "on" : ""}`} onClick={() => setFilter(f)}>{f[0]!.toUpperCase() + f.slice(1)}</button>)}
          </div>
        )}
        <Link className="al-btn ghost" to="/challenges">New challenge</Link>
      </div>
      {cards.length > 1 && (
        <div className="al-roster">
          {shown.length === 0 && <p className="mute">No accounts match this filter.</p>}
          {shown.map((k) => {
            const v = knightView(k.c), ch = k.c.account.equity - k.c.risk.startingBalance;
            return (
              <button key={k.key} type="button" className={k.key === sel.key ? "on" : ""} aria-pressed={k.key === sel.key} data-testid="knight-card" onClick={() => nav(`/barracks/${k.c.id}`, { replace: true })}>
                <b>{v.name}</b><span>{v.label} · {k.status}</span><em className={ch < 0 ? "dn" : ch > 0 ? "up" : ""}>{usd(k.c.account.equity, 2)}</em>
              </button>
            );
          })}
        </div>
      )}
      <Duel key={sel.key} k={sel} />
    </main>
  );
}

const stClass = (s: string) => (s === "dormant" || s === "archived" || s === "passed" ? "active" : s);

function Duel({ k }: { k: KnightCard }) {
  const c = k.c, v = knightView(c), r = c.risk, s = accountStatus(c), wounded = k.status === "wounded";
  const [replay, setReplay] = useState<Ceremony | null>(null);
  const ceremonies = (c.ceremonies ?? []) as Ceremony[];
  const notable = activityLines(c.combatLog, c.knight).slice(0, 3);
  // the same health as on the trading page: the knight's is the distance to the nearer limit, the boss's the distance to the target
  const dd = r.drawdownRemaining < r.dailyRemaining;
  const kHp = wounded ? 0 : 1 - Math.max(0, Math.min(1, Math.max(r.dailyUsedPct, r.drawdownUsedPct)));
  const kLeft = Math.max(0, dd ? r.drawdownRemaining : r.dailyRemaining);
  const hasBoss = r.targetProgressPct !== null;
  const bHp = hasBoss ? Math.max(0, Math.min(1, 1 - r.targetProgressPct!)) : 1;
  const toGo = hasBoss ? Math.max(0, r.targetEquity! - r.balance) : 0;
  const p = c.pathToFunded;
  const quests = c.stage === "evaluation" && c.status === "active" && p ? requirements(p).filter((q) => q.id !== "flat") : [];
  const name: Record<string, string> = p ? { target: `Win ${usd(p.targetProfit, 0)}`, days: `Trade on ${p.minTradingDays} days`, bestday: `Best day under ${Math.round(p.bestDay.maxShare * 100)}% of profit` } : {};
  const change = c.account.equity - r.startingBalance;

  // a closed trade is a blow: the dots of the one who was hit are thrown apart
  const stage = useRef<HTMLDivElement>(null), bal = useRef(r.balance);
  const [hit, setHit] = useState<{ id: number; side: "k" | "b"; amount: number } | null>(null);
  useEffect(() => {
    const d = r.balance - bal.current;
    bal.current = r.balance;
    if (Math.abs(d) < 0.01) return;
    const b = stage.current?.getBoundingClientRect();
    if (b) field.burst(b.left + b.width * (d > 0 ? 0.7 : 0.22), b.top + b.height * 0.45, 1);
    setHit({ id: Date.now(), side: d > 0 ? "b" : "k", amount: Math.abs(d) });
    const t = window.setTimeout(() => setHit(null), 1600);
    return () => clearTimeout(t);
  }, [r.balance]);

  return (
    <section className="al-duel" data-testid="knight-detail">
      <div className="al-ring" data-testid="battle-slot" ref={stage}>
        <Stage shape={hasBoss ? `duel:${shapeOfTier(c.tier === "demo" ? "squire" : c.tier)}` : shapeOfTier(c.tier)} hpK={wounded ? 0.45 : 0.35 + 0.65 * kHp} hpB={0.15 + 0.85 * bHp} light={k.status === "dormant" || wounded ? 0.55 : 1} label={hasBoss ? `${v.name} against the Phoenix` : v.name} />
        <div className="al-side k">
          <b data-testid="knight-title">{v.title}</b>
          <DotBar value={kHp} n={22} label={`${v.name}, health`} />
          <span><Figure value={usd(kLeft)} /> {wounded ? "left. The knight is down" : dd ? "until the floor" : "left to lose today"}</span>
        </div>
        <div className="al-side b">
          <b>{hasBoss ? (bHp <= 0 ? "The Phoenix is beaten" : "The Phoenix") : "Funded account"}</b>
          {hasBoss && <DotBar value={bHp} n={22} hot flip label="The Phoenix, health" />}
          <span><Figure value={hasBoss ? usd(toGo) : usd(Math.max(0, r.profitLoss))} /> {hasBoss ? "to go" : "profit"}</span>
        </div>
        {hit && <i key={hit.id} className={`al-hit ${hit.side}`}>-{usd(hit.amount, hit.amount < 100 ? 2 : 0)}</i>}
      </div>
      <div className="al-under" data-testid="account-meter">
        <div className="al-now">
          <span className={`st ${stClass(k.status)}`}>{k.status}</span>
          <h2 data-tone={s.tone} data-testid="account-status">{s.title}</h2>
          {s.note && <p>{s.note}</p>}
          <small>{v.demo ? "Free demo" : `${tierDisplayName(c.tier)} · ${c.stage === "funded" ? "funded" : "challenge"}`} · {usd(r.startingBalance)} at the start</small>
        </div>
        <div className="al-eq"><small>Account now</small><b>{usd(c.account.equity, 2)}</b>{change !== 0 && <em className={change < 0 ? "dn" : "up"}>{usdSigned(change, 2)}</em>}
          {wounded ? <Link className="al-btn" to={`/revive/${c.id}`} data-testid="detail-revive">Revive</Link> : <Link className="al-btn" to={`/terminal/${c.id}`} data-testid="detail-enter">Trade this account</Link>}
        </div>
        {quests.length > 0 && (
          <div className="al-q" data-testid="quests">
            <small>To pass: {quests.filter((q) => q.ok).length} of {quests.length} done</small>
            <ul>{quests.map((q) => <li key={q.id} className={q.ok ? "ok" : ""} title={q.hint}><i aria-hidden />{name[q.id] ?? q.label}<b>{q.id === "target" ? usd(Math.max(0, p!.closedProfit), 0) : q.value}</b></li>)}</ul>
          </div>
        )}
      </div>
      {!v.demo && (
        <details className="ac-more al-more">
          <summary>Knight and progress</summary>
          <div className="al-more-in">
            <dl>
              <div><dt>Attempts</dt><dd>{k.battles}</dd></div>
              <div><dt>Passed</dt><dd>{k.bosses}</dd></div>
              <div><dt>Best result</dt><dd className={(k.bestReturn ?? 0) >= 0 ? "up" : "dn"}>{k.bestReturn === undefined ? "-" : pctSigned(k.bestReturn)}</dd></div>
              {notable.map((e, i) => <div key={i}><dt>{dayLabel(e.ts).slice(0, 6)}</dt><dd>{e.title}</dd></div>)}
            </dl>
            <div className="kd-acts">
              {ceremonies.length > 0 && <button className="al-btn ghost" type="button" onClick={() => setReplay(ceremonies[ceremonies.length - 1] ?? null)} data-testid="replay-ceremony">Replay</button>}
              <button className="al-btn ghost" type="button" onClick={() => void api.setListing(c.id, Boolean(c.listing?.optedOut), Boolean(c.listing?.showWallet)).then(() => window.location.reload())}>{c.listing?.optedOut ? "Show on leaderboard" : "Hide from leaderboard"}</button>
            </div>
          </div>
        </details>
      )}
      {replay && <CeremonyOverlay ceremony={replay} onClose={() => setReplay(null)} />}
    </section>
  );
}
