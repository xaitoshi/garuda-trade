import { artState, bossState, knightView } from "../lib/knight";
import { dailyCountdownMs, hms, usd } from "../lib/format";
import { useNow } from "../lib/hooks";
import { compactHud, pairUsd } from "../lib/terminalHud";
import type { ChallengeState } from "../lib/types";
import { BossImg, KnightImg } from "./Art";

const SEGS = 10;

function MiniBar({ pct, side }: { pct: number; side: "k" | "b" }) {
  const lit = Math.max(0, Math.min(SEGS, Math.ceil((pct / 100) * SEGS - 0.001)));
  return (
    <span className={`term-hp ${side}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      {Array.from({ length: SEGS }, (_, i) => (
        <i key={i} className={i < lit ? "on" : ""} />
      ))}
    </span>
  );
}

function StatsIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2 12.5V9.2M6 12.5V6.4M10 12.5V3.8M14 12.5V7.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function CollapseIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 10.2 8 5.8l4.5 4.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Shared Stats / Compact control. Expanded uses Compact plus a chevron-up. */
export function TerminalStatsToggle({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`term-hud-stats${expanded ? " on" : ""}`}
      aria-expanded={expanded}
      aria-controls="terminal-stats-drawer"
      data-testid="terminal-stats-toggle"
      onClick={onToggle}
    >
      {expanded ? <CollapseIcon /> : <StatsIcon />}
      {expanded ? "Compact" : "Stats"}
    </button>
  );
}

/** Slim Propr-style status bar: mini Knight vs Phoenix, account meters, Stats toggle. */
export function TerminalHudBar({
  c,
  onToggle,
  showToggle = true,
}: {
  c: ChallengeState;
  onToggle: () => void;
  showToggle?: boolean;
}) {
  const k = knightView(c);
  const m = compactHud(c);
  const now = useNow(1000);
  const reset = dailyCountdownMs(c, now);
  const kLow = m.knightHp < 25;
  return (
    <div className={`term-hud${m.locked ? " is-locked" : ""}${kLow ? " k-low" : ""}`} data-testid="terminal-hud">
      <div className="term-hud-row term-hud-row-top">
        <div className="term-hud-duel" data-testid="terminal-hud-duel">
          <span className="term-hud-fighter k" title={k.title}>
            <span className="term-hud-por">
              <KnightImg level={k.level} state={artState(c)} fill className="term-hud-img" alt="" />
            </span>
            <MiniBar pct={m.knightHp} side="k" />
          </span>
          <span className="term-hud-vs" aria-hidden>
            vs
          </span>
          <span className="term-hud-fighter b" title={m.hasBoss ? "The Phoenix" : "Funded account"}>
            <span className="term-hud-por">
              <BossImg state={bossState(c)} fill className="term-hud-img" alt="" />
            </span>
            <MiniBar pct={m.phoenixHp} side="b" />
          </span>
        </div>

        <div className="term-hud-seg term-hud-badge" data-testid="terminal-hud-badge">
          <span className={`term-hud-pill term-hud-pill-${m.phase.toLowerCase()}`}>{m.badge}</span>
        </div>

        <div className="term-hud-seg term-hud-equity" data-testid="terminal-hud-equity">
          <span>Equity</span>
          <b>{usd(m.equity, 2)}</b>
        </div>
      </div>

      <div className="term-hud-row term-hud-row-bot">
        <div className="term-hud-seg term-hud-target" data-testid="terminal-hud-target">
          <span>Profit Target</span>
          <b>{m.targetLimit === null ? usd(Math.max(0, c.risk.profitLoss), 0) : pairUsd(m.targetClosed, m.targetLimit)}</b>
        </div>

        <div className={`term-hud-seg term-hud-daily${m.locked ? " is-locked" : ""}`} data-testid="terminal-hud-daily">
          <span>Daily Loss</span>
          <b>
            {pairUsd(m.dailyUsed, m.dailyLimit)}
            {m.locked && (
              <em className="term-hud-lock" data-testid="terminal-hud-lock">
                LOCKED · {hms(reset)}
              </em>
            )}
          </b>
        </div>

        <div className="term-hud-seg term-hud-dd" data-testid="terminal-hud-dd">
          <span>Max Drawdown</span>
          <b>{pairUsd(m.drawdownUsed, m.drawdownLimit)}</b>
        </div>
      </div>

      {showToggle && <TerminalStatsToggle expanded={false} onToggle={onToggle} />}
    </div>
  );
}

/** Expanded HUD chrome: daily-lock countdown stays visible, Compact collapses back to the slim bar. */
export function TerminalStatsChrome({ c, onToggle }: { c: ChallengeState; onToggle: () => void }) {
  const locked = Boolean(c.dailyLocked || c.risk.dailyLocked);
  const now = useNow(1000);
  const reset = dailyCountdownMs(c, now);
  return (
    <div className="term-stats-chrome" data-testid="terminal-stats-chrome">
      {locked && (
        <em className="term-hud-lock" data-testid="terminal-hud-lock">
          LOCKED · {hms(reset)}
        </em>
      )}
      <TerminalStatsToggle expanded onToggle={onToggle} />
    </div>
  );
}
