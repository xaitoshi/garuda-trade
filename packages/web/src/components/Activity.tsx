import { api } from "../lib/api";
import { activityLines } from "../lib/activity";
import { clock, dayLabel } from "../lib/format";
import { usePoll } from "../lib/hooks";
import type { ChallengeState } from "../lib/types";

/** The Activity tab: warnings, locks, the end of a challenge, payouts. The state carries only the last 20 lines, mostly trades, so the full log is read. */
export function Activity({ c }: { c: ChallengeState }) {
  const last = c.combatLog[c.combatLog.length - 1]?.ts ?? 0;
  const log = usePoll(() => api.accountLog(c.id), 60_000, `${c.id}:${last}`);
  const lines = activityLines(log.data?.entries ?? c.combatLog, c.knight);
  return (
    <ul className="act" data-testid="activity">
      {lines.length === 0 && <li className="mute">{log.loading ? "Loading…" : "Nothing yet. Warnings, locks and payouts show up here."}</li>}
      {lines.map((l, i) => (
        <li key={`${l.ts}-${i}`} data-tone={l.tone}>
          <div><b>{l.title}</b>{l.detail && <span>{l.detail}</span>}</div>
          <time dateTime={new Date(l.ts).toISOString()}>{dayLabel(l.ts).slice(0, 6)}, {clock(l.ts).slice(0, 5)}</time>
        </li>
      ))}
    </ul>
  );
}
