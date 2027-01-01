import { useEffect, useRef, useState } from "react";
import { COMMON_RULES, PAID_TIER_ORDER, TIERS } from "@garuda/rules";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/hooks";
import { pct, usd } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { TierId } from "../../lib/types";
import type { TierCardProps } from "../world";
import { field } from "./field";
import { Figure, Stage, shapeOfTier } from "./kit";

export function ChallengesIntro() {
  const { rules } = useSession();
  const c = rules?.common ?? COMMON_RULES, tiers = rules?.tiers ?? TIERS;
  const wl = new Set<string>(usePoll(() => api.launch(), 60_000, "launch-home", true, "launch").data?.waitlist ?? []);
  const open = PAID_TIER_ORDER.filter((x) => !wl.has(x));
  const from = Math.min(...(open.length ? open : PAID_TIER_ORDER).map((x) => tiers[x].fee));
  return (
    <header className="al-chin">
      <h1 className="pt">Get a funded account</h1>
      <ol data-testid="how-it-works">
        <li><b>Pay once</b><span>From {usd(from)}. No monthly fee.</span></li>
        <li><b>Make {pct(c.profitTargetPct, 0)}</b><span>Trade practice money. Do not lose {pct(c.dailyLossPct, 0)} in a day or {pct(c.maxDrawdownPct, 0)} in total.</span></li>
        <li><b>Keep {pct(c.profitSplit, 0)}</b><span>Pass, trade our account, get paid in USDC.</span></li>
      </ol>
    </header>
  );
}

export function Tiers({ cards }: { cards: TierCardProps[] }) {
  const chosen = cards.find((x) => x.selected)?.id;
  const [near, setNear] = useState<TierId>("squire");
  const id = chosen ?? near;
  const card = cards.find((x) => x.id === id) ?? cards[0]!;
  const c = card.rules.common, s = card.spec, demo = card.id === "demo";
  const stage = useRef<HTMLDivElement>(null);
  const was = useRef(id);
  useEffect(() => {
    if (was.current === id) return;
    was.current = id;
    const r = stage.current?.getBoundingClientRect();
    if (r?.width) field.burst(r.left + r.width / 2, r.top + r.height / 2, 0.32);
  }, [id]);
  useEffect(() => { ["pixel", "squire", "knight", "paladin", "ascended", "mark"].forEach((x) => field.want(x, 200)); }, []);
  return (
    <div className="al-shop">
      <ul className="al-offers">
        {cards.map((x) => {
          const free = x.id === "demo", dead = Boolean(x.locked || x.disabled || !x.onPick);
          return (
            <li key={x.id} className={x.id === id ? "on" : ""} data-testid={`tier-${x.id}`} onPointerEnter={(e) => { if (e.pointerType === "mouse") setNear(x.id); }} onFocus={() => setNear(x.id)} onClick={() => setNear(x.id)}>
              <div className="al-offer">
                <div className="al-o-n"><b>{free ? "Free demo" : x.spec.name}</b><span>{x.pill.text}</span></div>
                <div className="al-o-s"><b>{usd(x.spec.accountSize)}</b><span>practice account</span></div>
                <div className="al-o-w"><b>{usd(x.spec.accountSize * x.rules.common.profitTargetPct)}</b><span>to pass</span></div>
                <div className="al-o-p"><b>{free ? "$0" : usd(x.spec.fee, x.spec.fee % 1 ? 2 : 0)}</b><span>{free ? "no fee" : "once"}</span></div>
                <button className={`al-btn ${free ? "ghost" : ""}`} type="button" disabled={dead} onClick={x.onPick} data-testid={`pick-${x.id}`}>{x.btn}</button>
              </div>
              {x.children}
            </li>
          );
        })}
      </ul>
      <div className="al-look" ref={stage}>
        <Stage shape={shapeOfTier(card.id)} label={demo ? "Garuda mark made of dots" : `${s.name} made of dots`} />
        <div className="al-look-t">
          <p><b>{demo ? "Free demo" : s.name}</b><Figure value={usd(s.accountSize)} /></p>
          <dl>
            <div><dt>Daily loss</dt><dd>{usd(s.accountSize * c.dailyLossPct)} ({pct(c.dailyLossPct, 0)})</dd></div>
            <div><dt>Total loss</dt><dd>{usd(s.accountSize * c.maxDrawdownPct)} ({pct(c.maxDrawdownPct, 0)})</dd></div>
            <div><dt>{demo ? "Leads to funding" : "Your share"}</dt><dd>{demo ? "No" : pct(c.profitSplit, 0)}</dd></div>
            <div><dt>Time limit</dt><dd>None</dd></div>
          </dl>
          <small>{card.note}</small>
        </div>
      </div>
    </div>
  );
}
