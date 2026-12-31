import { ACCOUNT_SIZE, DAILY_FLOOR, DAILY_LOSS_PCT, DAILY_LOSS_USD, DRAWDOWN_FLOOR, MAX_DRAWDOWN_PCT, MAX_DRAWDOWN_USD, formatCalmUsd } from "../../lib/calmTrade";

export function CalmRules({ equity }: { equity: number }) {
  const min = DRAWDOWN_FLOOR - 40;
  const max = ACCOUNT_SIZE + 80;
  const span = max - min;
  const at = (v: number) => ((v - min) / span) * 100;
  return (
    <div className="calm-rules" data-testid="calm-rules">
      <div className="calm-rules-hd">
        <span>Squire · {formatCalmUsd(ACCOUNT_SIZE)}</span>
        <span>Daily {Math.round(DAILY_LOSS_PCT * 100)}% · {formatCalmUsd(DAILY_LOSS_USD)}</span>
        <span>Max {Math.round(MAX_DRAWDOWN_PCT * 100)}% · {formatCalmUsd(MAX_DRAWDOWN_USD)}</span>
      </div>
      <div className="calm-band" aria-hidden>
        <i className="calm-band-dd" style={{ left: `${at(DRAWDOWN_FLOOR)}%`, width: `${at(DAILY_FLOOR) - at(DRAWDOWN_FLOOR)}%` }} />
        <i className="calm-band-day" style={{ left: `${at(DAILY_FLOOR)}%`, width: `${at(ACCOUNT_SIZE) - at(DAILY_FLOOR)}%` }} />
        <b className="calm-band-eq" style={{ left: `${at(equity)}%` }} />
      </div>
      <div className="calm-rules-ft">
        <span>Drawdown floor {formatCalmUsd(DRAWDOWN_FLOOR)}</span>
        <span>Daily floor {formatCalmUsd(DAILY_FLOOR)}</span>
      </div>
    </div>
  );
}
