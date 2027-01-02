import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { compactSize, deskMeters, deskPhase, limitTone, shortChallengeId, type MeterTone } from "../lib/deskMeters";
import { dailyCountdownMs, hms, pct, usd } from "../lib/format";
import { useNow } from "../lib/hooks";
import type { ChallengeState } from "../lib/types";

const DAILY_RESET_TIP =
  "Daily loss uses a rolling 24 hour window. Hitting the 3% daily floor flattens open positions and locks new opens for 24 hours from that moment. Your account stays alive unless you hit the 6% Max Drawdown.";

function Bar({ fraction, tone }: { fraction: number; tone: MeterTone }) {
  return (
    <span className={`desk-bar desk-tone-${tone}`} role="progressbar" aria-valuenow={Math.round(fraction * 100)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${Math.min(100, Math.max(0, fraction * 100))}%` }} />
    </span>
  );
}

function pair(used: number, limit: number) {
  return `${usd(Math.max(0, used), 0)}/${usd(Math.max(0, limit), 0)}`;
}

function Sheet({ title, testid, onClose, children }: { title: string; testid: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="desk-sheet-wrap" data-testid={testid}>
      <button type="button" className="desk-sheet-backdrop" aria-label="Close" onClick={onClose} />
      <div className="desk-sheet" role="dialog" aria-label={title}>
        <div className="desk-sheet-hd">
          <b>{title}</b>
          <button type="button" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="desk-sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** Variant A: one sticky strip. Desktop /terminal does not render this. */
export function DeskStatusBar({ c }: { c: ChallengeState }) {
  const [stats, setStats] = useState(false);
  const [picker, setPicker] = useState(false);
  const [accounts, setAccounts] = useState<ChallengeState[] | null>(null);
  const m = deskMeters(c);
  const phase = deskPhase(c);
  const dailyTone = limitTone(m.dailyPct, m.breached);
  const ddTone = limitTone(m.drawdownPct, m.breached);
  const p = c.pathToFunded;
  const now = useNow(1000);
  const reset = hms(dailyCountdownMs(c, now));
  const locked = Boolean(c.dailyLocked || c.risk.dailyLocked);
  const closingOut = Boolean(c.lockOnFlatArmed) && !locked;

  useEffect(() => {
    if (!picker) return;
    let live = true;
    api.challenges().then((rows) => { if (live) setAccounts(rows); }).catch(() => { if (live) setAccounts([]); });
    return () => { live = false; };
  }, [picker]);

  return (
    <>
      <div className="desk-strip" data-testid="desk-status">
        <button type="button" className="desk-acct" data-testid="desk-account-chip" onClick={() => setPicker(true)}>
          <span className={`desk-badge desk-badge-${phase.toLowerCase()}`}>{phase}</span>
          <b>{compactSize(c.account.startingBalance)}</b>
          <span className="desk-id">{shortChallengeId(c.id)}</span>
        </button>
        <div className="desk-seg" data-testid="desk-meter-balance">
          <span>Balance</span>
          <b>{usd(m.balance, 2)}</b>
        </div>
        <div className="desk-seg desk-tone-ok" data-testid="desk-meter-target" data-tone="ok">
          <span>Target</span>
          <Bar fraction={m.targetPct} tone="ok" />
          <b>{m.targetLimit === null ? usd(m.targetClosed, 0) : pair(m.targetClosed, m.targetLimit)}</b>
        </div>
        <div className={`desk-seg desk-tone-${ddTone}`} data-testid="desk-meter-drawdown" data-tone={ddTone}>
          <span>Drawdown</span>
          <Bar fraction={m.drawdownPct} tone={ddTone} />
          <b>{pair(m.drawdownUsed, m.drawdownLimit)}</b>
        </div>
        <div className={`desk-seg desk-tone-${dailyTone}`} data-testid="desk-meter-daily" data-tone={dailyTone} title={DAILY_RESET_TIP}>
          <span>Daily</span>
          <Bar fraction={m.dailyPct} tone={dailyTone} />
          <b>{pair(m.dailyUsed, m.dailyLimit)}</b>
          <span className="desk-reset" data-testid="desk-daily-reset">{locked ? `Unlock ${reset}` : closingOut ? "Close only" : `Window ${reset}`}</span>
        </div>
        <button type="button" className="desk-stats" data-testid="desk-stats-open" onClick={() => setStats(true)}>Stats</button>
      </div>
      {picker && (
        <Sheet title="Accounts" testid="desk-account-sheet" onClose={() => setPicker(false)}>
          <div className="mini-tiers">
            {(accounts ?? []).map((a) => (
              <Link key={a.id} to={`/m/desk/${a.id}`} data-testid="desk-account" data-stage={a.stage} onClick={() => setPicker(false)}>
                <span><b>{a.knight}</b><small> {deskPhase(a)} · {a.status}</small></span>
                <b>{compactSize(a.account.startingBalance)}</b>
              </Link>
            ))}
          </div>
          {accounts && accounts.length === 0 && <p className="lede">No accounts yet.</p>}
        </Sheet>
      )}
      {stats && (
        <Sheet title="Stats" testid="desk-stats-sheet" onClose={() => setStats(false)}>
          <div className="desk-row"><span>Equity</span><b>{usd(m.balance, 2)}</b></div>
          <div className="desk-row desk-tone-ok">
            <span>Profit target</span>
            <Bar fraction={m.targetPct} tone="ok" />
            <b>{m.targetLimit === null ? usd(m.targetClosed, 0) : pair(m.targetClosed, m.targetLimit)}</b>
          </div>
          <div className={`desk-row desk-tone-${ddTone}`}>
            <span>Max drawdown</span>
            <Bar fraction={m.drawdownPct} tone={ddTone} />
            <b>{pair(m.drawdownUsed, m.drawdownLimit)}</b>
          </div>
          <div className={`desk-row desk-tone-${dailyTone}`}>
            <span>Daily loss</span>
            <Bar fraction={m.dailyPct} tone={dailyTone} />
            <b>{pair(m.dailyUsed, m.dailyLimit)}</b>
          </div>
          <div className="desk-row"><span>Daily buffer</span><b>{usd(Math.max(0, m.dailyLimit - m.dailyUsed), 0)}</b></div>
          <div className="desk-row" title={DAILY_RESET_TIP}><span>{locked ? "Unlocks in" : "Window ends in"}</span><b data-testid="desk-stats-reset">{reset}</b></div>
          <div className="desk-row"><span>Drawdown buffer</span><b>{usd(Math.max(0, m.drawdownLimit - m.drawdownUsed), 0)}</b></div>
          {p && (
            <>
              <div className="desk-row"><span>Trading days</span><b>{Math.min(p.tradingDays, p.minTradingDays)} / {p.minTradingDays}</b></div>
              {p.bestDay.maxShare < 1 && (
                <div className="desk-row"><span>Best day</span><b>{p.bestDay.share === null ? "No profit yet" : `${pct(p.bestDay.share, 0)} of ${pct(p.bestDay.maxShare, 0)}`}</b></div>
              )}
              <div className="desk-row"><span>Open positions</span><b>{p.flat ? "Flat" : `${p.openPositions} open`}</b></div>
            </>
          )}
          <p className="desk-note">Closed profit is the only profit that counts toward the target.</p>
        </Sheet>
      )}
    </>
  );
}
