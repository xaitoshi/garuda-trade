import { useRef, type PointerEvent } from "react";

import { formatCalmPrice, restingWeight, type CalmPlan } from "../../lib/calmTrade";

export function CalmLadder({
  levels,
  mark,
  phase,
  digits,
  hover,
  plan,
  onHover,
  onLeave,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: {
  levels: number[];
  mark: number;
  phase: number;
  digits: number;
  hover: number | null;
  plan: CalmPlan;
  onHover: (index: number) => void;
  onLeave: () => void;
  onPointerDown: (index: number) => void;
  onPointerMove: (index: number, event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const indexAt = (clientY: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || box.height <= 0) return 0;
    const i = Math.floor(((clientY - box.top) / box.height) * levels.length);
    return Math.max(0, Math.min(levels.length - 1, i));
  };

  const lo = Math.min(plan.entry, plan.stop, plan.target);
  const hi = Math.max(plan.entry, plan.stop, plan.target);

  return (
    <div
      ref={ref}
      className="calm-ladder"
      data-testid="calm-ladder"
      onPointerLeave={onLeave}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const i = indexAt(e.clientY);
        onHover(i);
        onPointerDown(i);
      }}
      onPointerMove={(e) => {
        const i = indexAt(e.clientY);
        onHover(i);
        onPointerMove(i, e);
      }}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {hover !== null && (
        <i
          className="calm-cross"
          style={{ top: `${((hover + 0.5) / levels.length) * 100}%` }}
          aria-hidden
        />
      )}
      {levels.map((price, i) => {
        const weight = restingWeight(price, mark, phase);
        const inRange = price <= hi && price >= lo;
        const isEntry = price === plan.entry;
        const isStop = price === plan.stop;
        const isTarget = price === plan.target;
        const isMark = Math.abs(price - mark) <= Math.abs((levels[1] ?? price) - price) / 2;
        const lit = hover === i;
        return (
          <div
            key={price}
            className={`calm-row${lit ? " is-hover" : ""}${inRange ? " is-range" : ""}${isEntry ? " is-entry" : ""}${isStop ? " is-stop" : ""}${isTarget ? " is-target" : ""}${isMark ? " is-mark" : ""}`}
            data-price={price}
            data-testid={lit ? "calm-row-hover" : undefined}
          >
            <span className="calm-px">{lit ? formatCalmPrice(price, digits) : ""}</span>
            <span className="calm-bar" style={{ ["--w" as string]: `${Math.round(weight * 100)}%`, ["--a" as string]: (0.18 + weight * 0.62).toFixed(3) }} />
            <span className="calm-sz">{lit ? `${(weight * 12).toFixed(2)}` : isStop ? "Stop" : isTarget ? "Target" : isEntry ? "Entry" : ""}</span>
          </div>
        );
      })}
    </div>
  );
}
