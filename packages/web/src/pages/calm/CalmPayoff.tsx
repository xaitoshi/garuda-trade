import { useMemo } from "react";
import {
  DAILY_LOSS_USD,
  dailyLossPrice,
  formatCalmPrice,
  formatCalmUsd,
  liquidationPrice,
  payoffAt,
  type CalmPlan,
} from "../../lib/calmTrade";

export function CalmPayoff({
  plan,
  size,
  leverage,
  digits,
}: {
  plan: CalmPlan;
  size: number;
  leverage: number;
  digits: number;
}) {
  const w = 640;
  const h = 132;
  const padX = 8;
  const padY = 16;
  const liq = liquidationPrice(plan.side, plan.entry, leverage);
  const day = dailyLossPrice(plan.side, plan.entry, size, DAILY_LOSS_USD);
  const lo = Math.min(plan.stop, plan.target, plan.entry, day);
  const hi = Math.max(plan.stop, plan.target, plan.entry, day);
  const pad = Math.max((hi - lo) * 0.12, 1);
  const priceMin = lo - pad;
  const priceMax = hi + pad;

  const { line, zeroY, marks } = useMemo(() => {
    const samples = 72;
    const pnls: number[] = [];
    for (let i = 0; i < samples; i++) {
      const px = priceMin + ((priceMax - priceMin) * i) / (samples - 1);
      pnls.push(payoffAt(plan, size, px));
    }
    const peak = Math.max(40, ...pnls.map((n) => Math.abs(n)), DAILY_LOSS_USD);
    const xOf = (price: number) => {
      const raw = padX + ((price - priceMin) / Math.max(1, priceMax - priceMin)) * (w - padX * 2);
      return Math.min(w - padX, Math.max(padX, raw));
    };
    const yOf = (pnl: number) => padY + ((peak - pnl) / (peak * 2)) * (h - padY * 2);
    const zero = yOf(0);
    const pts = pnls.map((pnl, i) => {
      const px = priceMin + ((priceMax - priceMin) * i) / (samples - 1);
      return { x: xOf(px), y: yOf(pnl), pnl };
    });
    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    return {
      line: d,
      zeroY: zero,
      marks: [
        { key: "liq", label: "Liq", x: xOf(liq), price: liq },
        { key: "day", label: "Daily", x: xOf(day), price: day },
        { key: "be", label: "Entry", x: xOf(plan.entry), price: plan.entry },
      ],
    };
  }, [plan, size, priceMin, priceMax, liq, day]);

  return (
    <div className="calm-payoff" data-testid="calm-payoff">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Payoff">
        <defs>
          <clipPath id="calm-above">
            <rect x="0" y="0" width={w} height={zeroY} />
          </clipPath>
          <clipPath id="calm-below">
            <rect x="0" y={zeroY} width={w} height={h - zeroY} />
          </clipPath>
        </defs>
        <line className="calm-zero" x1={padX} x2={w - padX} y1={zeroY} y2={zeroY} />
        {marks.map((m) => (
          <g key={m.key}>
            <line className={`calm-guide calm-mark-${m.key}`} x1={m.x} x2={m.x} y1={8} y2={h - 8} />
          </g>
        ))}
        <path className="calm-pay-up" d={line} clipPath="url(#calm-above)" />
        <path className="calm-pay-dn" d={line} clipPath="url(#calm-below)" />
      </svg>
      <div className="calm-pay-legend">
        <span>Payoff</span>
        <span>Liq {formatCalmPrice(liq, digits)}</span>
        <span>Daily {formatCalmPrice(day, digits)}</span>
        <span>{formatCalmUsd(0)}</span>
      </div>
    </div>
  );
}
