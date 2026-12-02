import { useState } from "react";
import type { Scenario } from "../lib/rev";

const REVENUE = "#f4f4f5";
const COST = "#ff4953";
const NET = "#3ce362";
const GRID = "#ffffff14";
const AXIS = "#979899";
const ZERO = "#ffffff73";

interface Box {
  w: number;
  h: number;
  l: number;
  r: number;
  t: number;
  b: number;
}

const BAR_BOX: Box = { w: 640, h: 286, l: 58, r: 12, t: 16, b: 48 };
const LINE_BOX: Box = { w: 640, h: 256, l: 58, r: 18, t: 36, b: 32 };

function plot(box: Box) {
  return { w: box.w - box.l - box.r, h: box.h - box.t - box.b };
}

function niceStep(span: number, count: number): number {
  if (!(span > 0) || count <= 0) return 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm >= 7 ? 10 : norm >= 3 ? 5 : norm >= 1.5 ? 2 : 1;
  return nice * mag;
}

function axisTicks(min: number, max: number, count = 4): number[] {
  const step = niceStep(max - min, count);
  const start = Math.ceil((min - step * 1e-6) / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.01 && ticks.length < 8; v += step) {
    ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  }
  if (ticks.length === 0) ticks.push(0);
  return ticks;
}

function moneyTick(n: number): string {
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1)}m`;
  if (a >= 10_000) {
    const k = a / 1000;
    return `${sign}$${k >= 100 ? Math.round(k) : k.toFixed(k >= 10 ? 0 : 1)}k`;
  }
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}

function moneyScale(values: number[]): { min: number; max: number } {
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (max - min < 1) {
    min = Math.min(min, 0);
    max = Math.max(max, 1);
  }
  const span = max - min;
  if (min < 0) min -= span * 0.08;
  max += span * 0.14;
  return { min, max };
}

function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <ul className="rev-legend">
      {items.map((item) => (
        <li key={item.label}>
          <i style={{ background: item.color }} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export function TierColumnChart({ scenario }: { scenario: Scenario }) {
  const box = BAR_BOX;
  const area = plot(box);
  const series = [
    { key: "revenue" as const, label: "Revenue", color: REVENUE },
    { key: "cost" as const, label: "Cost", color: COST },
    { key: "net" as const, label: "Net", color: NET },
  ];
  const values = scenario.tiers.flatMap((tier) => series.map((item) => tier[item.key]));
  const { min, max } = moneyScale(values);
  const y = (v: number) => box.t + ((max - v) / (max - min)) * area.h;
  const zero = y(0);
  const groupW = area.w / scenario.tiers.length;
  const barW = Math.min(26, Math.max(8, (groupW * 0.7) / series.length));
  const gap = 4;
  const cluster = series.length * barW + (series.length - 1) * gap;
  const ticks = axisTicks(min, max);
  const summary = scenario.tiers
    .map((tier) => `${tier.name} revenue ${tier.revenue}, cost ${tier.cost}, net ${tier.net}`)
    .join(". ");

  return (
    <figure className="rev-chart" data-testid="rev-chart-tiers">
      <figcaption>
        <div>
          <b>Net, revenue and cost by tier</b>
          <span>For the buys typed above. A tier with no buys stays at zero.</span>
        </div>
        <Legend items={series.map(({ label, color }) => ({ label, color }))} />
      </figcaption>
      <svg viewBox={`0 0 ${box.w} ${box.h}`} role="img" aria-label={summary}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={box.l} x2={box.w - box.r} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? ZERO : GRID} />
            <text x={box.l - 8} y={y(tick) + 4} textAnchor="end" className="rev-ax">
              {moneyTick(tick)}
            </text>
          </g>
        ))}
        {scenario.tiers.map((tier, index) => {
          const cx = box.l + groupW * index + groupW / 2;
          const x0 = cx - cluster / 2;
          return (
            <g key={tier.id}>
              {series.map((item, s) => {
                const value = tier[item.key];
                if (value === 0) return null;
                const y0 = y(value);
                const top = Math.min(y0, zero);
                const height = Math.max(2, Math.abs(zero - y0));
                const color = item.key === "net" && value < 0 ? COST : item.color;
                return (
                  <rect
                    key={item.key}
                    x={x0 + s * (barW + gap)}
                    y={top}
                    width={barW}
                    height={height}
                    rx={3}
                    fill={color}
                  >
                    <title>{`${tier.name} ${item.label} ${moneyTick(value)}`}</title>
                  </rect>
                );
              })}
              <text x={cx} y={box.h - 28} textAnchor="middle" className="rev-ax">
                {tier.name}
              </text>
              {tier.net !== 0 && (
                <text x={cx} y={box.h - 14} textAnchor="middle" className="rev-ax" style={{ fill: tier.net < 0 ? COST : NET }}>
                  {moneyTick(tier.net)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

interface LinePoint {
  x: number;
  y: number;
}

interface Guide {
  x: number;
  label: string;
  dashed?: boolean;
}

export function MoneyLineChart({
  testId,
  title,
  hint,
  points,
  xMax,
  xTickSuffix,
  guides,
  aria,
}: {
  testId: string;
  title: string;
  hint: string;
  points: LinePoint[];
  xMax: number;
  xTickSuffix: string;
  guides: Guide[];
  aria: string;
}) {
  const box = LINE_BOX;
  const area = plot(box);
  const { min, max } = moneyScale(points.map((point) => point.y));
  const yOf = (v: number) => box.t + ((max - v) / (max - min)) * area.h;
  const xOf = (v: number) => box.l + (Math.max(0, Math.min(xMax, v)) / (xMax || 1)) * area.w;
  const zero = yOf(0);
  const ticks = axisTicks(min, max);
  const xTicks = axisTicks(0, xMax, 4).filter((tick) => tick >= 0 && tick <= xMax + 1e-6);
  const [hover, setHover] = useState<number | null>(null);

  const coords = points.map((point) => ({ ...point, px: xOf(point.x), py: yOf(point.y) }));
  const first = coords[0];
  const last = coords[coords.length - 1];
  const line = coords.map((point, i) => `${i === 0 ? "M" : "L"}${point.px.toFixed(2)},${point.py.toFixed(2)}`).join(" ");
  const areaPath = first && last ? `${line} L${last.px.toFixed(2)},${zero} L${first.px.toFixed(2)},${zero} Z` : "";
  const active = hover == null ? null : nearest(coords, hover);

  const move = (clientX: number, svg: SVGSVGElement) => {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const px = ((clientX - rect.left) / rect.width) * box.w;
    setHover(px);
  };

  return (
    <figure className="rev-chart" data-testid={testId}>
      <figcaption>
        <div>
          <b>{title}</b>
          <span>{hint}</span>
        </div>
      </figcaption>
      <svg
        viewBox={`0 0 ${box.w} ${box.h}`}
        role="img"
        aria-label={aria}
        onPointerMove={(e) => move(e.clientX, e.currentTarget)}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((tick) => (
          <g key={`y-${tick}`}>
            <line x1={box.l} x2={box.w - box.r} y1={yOf(tick)} y2={yOf(tick)} stroke={tick === 0 ? ZERO : GRID} />
            <text x={box.l - 8} y={yOf(tick) + 4} textAnchor="end" className="rev-ax">
              {moneyTick(tick)}
            </text>
          </g>
        ))}
        {xTicks.map((tick) => (
          <text key={`x-${tick}`} x={xOf(tick)} y={box.h - 10} textAnchor="middle" className="rev-ax">
            {trimTick(tick)}
            {xTickSuffix}
          </text>
        ))}
        {areaPath && <path d={areaPath} fill={NET} opacity={0.12} />}
        {line && <path d={line} fill="none" stroke={NET} strokeWidth={2} />}
        {guides.map((guide, index) => {
          const x = xOf(guide.x);
          const crowded = guides.some((other, otherIndex) => otherIndex !== index && Math.abs(other.x - guide.x) <= Math.max(1.5, xMax * 0.06));
          const place = guideLabel(guide, x, box, area.w, crowded);
          return (
            <g key={guide.label}>
              <line
                x1={x}
                x2={x}
                y1={box.t}
                y2={box.h - box.b}
                stroke={guide.dashed ? "#f4f4f5" : "#c7cbd5"}
                strokeDasharray={guide.dashed ? "4 4" : undefined}
                strokeWidth={guide.dashed ? 1.25 : 1}
              />
              <text x={place.x} y={place.y} textAnchor={place.anchor} className="rev-guide">
                {guide.label}
              </text>
            </g>
          );
        })}
        {active && (
          <g>
            <line x1={active.px} x2={active.px} y1={box.t} y2={box.h - box.b} stroke="#ffffff40" />
            <circle cx={active.px} cy={active.py} r={4.5} fill={active.y < 0 ? COST : NET} stroke="#000" strokeWidth={1} />
          </g>
        )}
      </svg>
      <p className="rev-readout" data-testid={`${testId}-readout`}>
        {active
          ? `${trimTick(active.x)}${xTickSuffix} → net ${moneyTick(active.y)}`
          : "Drag across the line. The readout follows the pointer."}
      </p>
    </figure>
  );
}

function nearest<T extends { px: number }>(points: T[], px: number): T | null {
  let best: T | null = null;
  let dist = Infinity;
  for (const point of points) {
    const d = Math.abs(point.px - px);
    if (d < dist) {
      dist = d;
      best = point;
    }
  }
  return best;
}

function guideLabel(guide: Guide, x: number, box: Box, plotW: number, crowded: boolean): { x: number; y: number; anchor: "start" | "end" } {
  const right = box.w - box.r - 4;
  const left = box.l + 4;
  if (crowded) {
    const anchor = guide.dashed ? "end" : "start";
    return { x: anchor === "end" ? Math.max(left, x - 8) : Math.min(right, x + 8), y: 22, anchor };
  }
  const anchor = x > box.l + plotW * 0.72 ? "end" : "start";
  return { x: anchor === "end" ? Math.max(left, x - 8) : Math.min(right, x + 8), y: 22, anchor };
}

function trimTick(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
