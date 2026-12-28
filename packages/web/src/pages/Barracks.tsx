import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api";
import { usePoll } from "../lib/hooks";
import { FILTERS, groupKnights, matches, type Filter, type KnightCard } from "../lib/barracks";
import { LEVELS, artState, knightView, tierDisplayName, type KnightLevel } from "../lib/knight";
import { dayLabel, pctSigned, usd } from "../lib/format";
import { Gate } from "../components/Gate";
import { KnightImg } from "../components/Art";
import { requirements } from "../components/PathToFunded";
import { PageSkeleton } from "../components/Skeleton";
import { CeremonyOverlay } from "../components/Ceremony";
import type { Ceremony } from "../lib/ceremony";

export function Barracks() {
  return (
    <Gate note="Sign in to see your accounts.">
      <BarracksView />
    </Gate>
  );
}

function BarracksView() {
  const { id } = useParams();
  const nav = useNavigate();
  const list = usePoll(() => api.challenges(), 8000, "barracks");
  const [filter, setFilter] = useState<Filter>("all");
  const cards = groupKnights(list.data ?? []);
  const detail = useRef<HTMLDivElement>(null);
  const pick = (k: KnightCard) => {
    nav(`/barracks/${k.c.id}`, { replace: true });
    // On a phone the details sit under the list: bring them into view.
    if (window.matchMedia("(max-width:1100px)").matches) window.setTimeout(() => detail.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const shown = cards.filter((k) => matches(k, filter));
  const sel = cards.find((k) => k.c.id === id || k.key === id) ?? shown[0] ?? cards[0];

  if (list.loading) return <PageSkeleton kind="cards" />;
  if (cards.length === 0) {
    return (
      <main className="pg-barracks">
        <div className="panel gate dots">
          <KnightImg level={1} size={140} />
          <h2 className="pt">No accounts yet</h2>
          <p className="mute">Start with the free demo, or pick a challenge to earn a funded account.</p>
          <Link className="btn btn-fire" to="/challenges">See challenges</Link>
        </div>
      </main>
    );
  }

  return (
    <main className="pg-barracks" data-testid="barracks">
      <div className="ac-hd">
        <h1 className="pt">Accounts</h1>
        <Link className="btn btn-ghost btn-sm" to="/challenges">New challenge</Link>
      </div>
      {cards.length > 3 && (
        <div className="flt">
          {FILTERS.filter((f) => f === "all" || f === filter || cards.some((k) => matches(k, f))).map((f) => (
            <button key={f} className={`chip ${f === filter ? "on" : ""}`} onClick={() => setFilter(f)}>
              {f[0]!.toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
      )}
      <div className={`lay${cards.length === 1 ? " one" : ""}`}>
        {cards.length > 1 && (
          <div className="grid">
            {shown.length === 0 && <p className="mute">No accounts match this filter.</p>}
            {shown.map((k) => (
              <Card key={k.key} k={k} selected={k.key === sel?.key} onPick={() => pick(k)} />
            ))}
          </div>
        )}
        {sel && <div ref={detail}><Detail k={sel} /></div>}
      </div>
    </main>
  );
}

const CLS: Record<string, string> = { wounded: "wd", ascended: "as", funded: "fd" };

function Card({ k, selected, onPick }: { k: KnightCard; selected: boolean; onPick: () => void }) {
  const v = knightView(k.c);
  return (
    <button className={`kc ${CLS[k.status] ?? ""} ${selected ? "sel" : ""}`} onClick={onPick} data-testid="knight-card">
      <div className="stage">
        <KnightImg level={v.level} state={artState(k.c)} fill alt="" />
      </div>
      <div className="top2">
        <span className={`st ${stClass(k.status)}`}>{k.status}</span>
        <span className="mono dim" style={{ fontSize: 11 }}>{k.idLabel}</span>
      </div>
      <div className="kc-foot">
        <div className="nm">{v.name}</div>
        <div className="mt">
          <span>{v.label}</span>
          <span>{v.demo ? "Demo" : k.c.stage === "funded" ? "Funded" : "Challenge"} · {usd(k.c.risk.startingBalance / 1000, k.c.risk.startingBalance % 1000 ? 1 : 0)}k</span>
        </div>
      </div>
    </button>
  );
}

const stClass = (s: string) => (s === "dormant" || s === "archived" || s === "passed" ? "active" : s);

function Detail({ k }: { k: KnightCard }) {
  const v = knightView(k.c);
  const [replay, setReplay] = useState<Ceremony | null>(null);
  const ceremonies = (k.c.ceremonies ?? []) as Ceremony[];
  const wounded = k.status === "wounded";
  const notable = k.c.combatLog.filter((e) => ["advance", "warning", "breach", "pass"].includes(e.kind)).slice(-3).reverse();
  return (
    <div className="panel det" data-testid="knight-detail">
      <div className="ac-top">
        <div>
          <b>{v.name}</b>
          <span className="mute">{v.demo ? "Free demo" : `${tierDisplayName(k.c.tier)} · ${k.c.stage === "funded" ? "funded" : "challenge"}`}</span>
        </div>
        <span className={`st ${stClass(k.status)}`}>{k.status}</span>
      </div>
      {wounded && <p className="mute">This account hit a loss limit. Revive it to keep trading.</p>}
      <dl className="ac-prog" data-testid="account-progress">
        <div><dt>Equity</dt><dd>{usd(k.c.account.equity, 2)}</dd></div>
        {!wounded && k.c.stage === "evaluation" && k.c.pathToFunded && requirements(k.c.pathToFunded).filter((r) => r.id !== "flat").map((r) => (
          <div key={r.id} title={r.hint}><dt>{r.label.replace(", closed trades", "")}</dt><dd className={r.ok && r.id !== "bestday" ? "up" : ""}>{r.value}</dd></div>
        ))}
      </dl>
      {wounded ? (
        <Link className="btn btn-fire ac-go" to={`/revive/${k.c.id}`} data-testid="detail-revive">Revive</Link>
      ) : (
        <Link className="btn btn-fire ac-go" to={`/terminal/${k.c.id}`} data-testid="detail-enter">Trade this account</Link>
      )}
      <div className="dstage" style={{ marginTop: 14 }}>
        <KnightImg level={v.level} state={artState(k.c)} fill alt="" />
      </div>
      {!v.demo && (
        <div className="stats">
          <div><b>{k.battles}</b><span>Attempts</span></div>
          <div><b>{k.bosses}</b><span>Passed</span></div>
          <div><b className={(k.bestReturn ?? 0) >= 0 ? "up" : "dn"}>{k.bestReturn === undefined ? "-" : pctSigned(k.bestReturn)}</b><span>Best result</span></div>
        </div>
      )}
      {!v.demo && <div className="evo">
        {v.tier === "pixel_knight" ? (
          <div className="on">
            <KnightImg level="pixel" size={50} />
            <small>Pixel Knight</small>
          </div>
        ) : LEVELS.map((l, i) => (
          <span key={l.level} style={{ display: "contents" }}>
            <div className={typeof v.level === "number" && l.level <= v.level ? "on" : ""}>
              <KnightImg level={l.level as KnightLevel} size={50} />
              <small>{l.name}</small>
            </div>
            {i < 3 && <i>›</i>}
          </span>
        ))}
      </div>}
      <div className="bh">
        {notable.map((e, i) => (
          <div key={i}><span>{e.text.length > 64 ? `${e.text.slice(0, 62)}...` : e.text}</span><small>{dayLabel(e.ts).slice(0, 6)}</small></div>
        ))}
      </div>
      {!v.demo && <div className="kd-acts">
        {ceremonies.length > 0 && (
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => setReplay(ceremonies[ceremonies.length - 1] ?? null)} data-testid="replay-ceremony">Replay</button>
        )}
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => void api.setListing(k.c.id, Boolean(k.c.listing?.optedOut), Boolean(k.c.listing?.showWallet)).then(() => window.location.reload())}
        >
          {k.c.listing?.optedOut ? "Show on leaderboard" : "Hide from leaderboard"}
        </button>
      </div>}
      {replay && <CeremonyOverlay ceremony={replay} onClose={() => setReplay(null)} />}
    </div>
  );
}
