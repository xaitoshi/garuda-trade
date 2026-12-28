import { accountStatus } from "../lib/accountStatus";
import { usd, usdSigned } from "../lib/format";
import type { ChallengeState } from "../lib/types";
import { BattleSlot } from "./Battle";
import { Icon, type IconName } from "./Icon";
import { requirements } from "./PathToFunded";

const QUEST_ICON: Record<string, IconName> = { target: "target", days: "calendar", bestday: "scales" };

/** The account in plain words, then the same battle card as the terminal, then what is left to do. */
export function AccountSummary({ c }: { c: ChallengeState }) {
  const s = accountStatus(c), equity = c.account.equity, change = equity - c.risk.startingBalance, p = c.pathToFunded;
  const quests = c.stage === "evaluation" && c.status === "active" && p ? requirements(p).filter((r) => r.id !== "flat") : [];
  const name: Record<string, string> = p ? { target: `Win ${usd(p.targetProfit, 0)}`, days: `Trade on ${p.minTradingDays} days`, bestday: `Best day under ${Math.round(p.bestDay.maxShare * 100)}% of profit` } : {};
  return (
    <div className="am" data-testid="account-meter">
      <div className="am-t">
        <div><h2 data-tone={s.tone} data-testid="account-status">{s.title}</h2>{s.note && <p>{s.note}</p>}</div>
        <div className="am-n"><b>{usd(equity, 2)}</b>{change !== 0 && <em className={change < 0 ? "dn" : "up"}>{usdSigned(change, 2)}</em>}</div>
      </div>
      <BattleSlot c={c} symbol="" />
      {quests.length > 0 && (
        <div className="am-q" data-testid="quests">
          <h3>Quests <span>{quests.filter((q) => q.ok).length} of {quests.length}</span></h3>
          <ul>
            {quests.map((q) => <li key={q.id} className={q.ok ? "ok" : ""} title={q.hint}><i aria-hidden>{q.ok ? "✓" : <Icon name={QUEST_ICON[q.id] ?? "target"} size={16} />}</i>{name[q.id] ?? q.label}<b>{q.id === "target" ? usd(Math.max(0, p!.closedProfit), 0) : q.value}</b></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
