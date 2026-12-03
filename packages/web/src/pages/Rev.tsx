import { useEffect, useState } from "react";
import { MoneyLineChart, TierColumnChart } from "../components/RevCharts";
import {
  DEFAULT_INPUTS,
  TIER_IDS,
  TIERS,
  breakevenPayoutPctOfSize,
  currentPayoutPctOfSize,
  formatBePct,
  formatCount,
  formatPct,
  formatUsd,
  levelUpTail,
  netByPaidShare,
  netByPayoutPct,
  payoutAxisMax,
  project,
  type CostMode,
  type PayoutModel,
  type RevInputs,
  type TierId,
} from "../lib/rev";
import "../rev.css";

const TAIL = levelUpTail();

interface Draft {
  buys: Record<TierId, string>;
  fundedPct: string;
  paidSharePct: string;
  payoutModel: PayoutModel;
  customUsd: string;
  customPct: string;
  costMode: CostMode;
  mirrorM: string;
  revivePct: string;
  otherCosts: string;
}

const INITIAL_DRAFT: Draft = {
  buys: { squire: "100", knight: "0", paladin: "0", ascended: "0" },
  fundedPct: "5",
  paidSharePct: "100",
  payoutModel: "A1",
  customUsd: "0",
  customPct: "4",
  costMode: "today",
  mirrorM: "0.1",
  revivePct: "0",
  otherCosts: "0",
};

const PAYOUTS: { id: PayoutModel; label: string; hint: string }[] = [
  { id: "A0", label: "A0", hint: "$0" },
  { id: "A1", label: "A1", hint: "4% of size" },
  { id: "A2", label: "A2", hint: "8% of size" },
  { id: "A3", label: "A3", hint: "3 level-ups" },
  { id: "customUsd", label: "Custom $", hint: "flat dollars" },
  { id: "customPct", label: "Custom %", hint: "of size" },
];

const COSTS: { id: CostMode; label: string; hint: string }[] = [
  { id: "today", label: "Today — routing OFF", hint: "Live product. Drawdown costs $0. The cash cost is the payout." },
  { id: "routing", label: "Routing ON — mirror m", hint: "What-if. Not live. Firm mirrors the position, then the account hits the 6% floor." },
  { id: "stacked", label: "Stacked worst case", hint: "What-if. Payout plus the full 6% of size, with no venue gain to offset it." },
];

function parseNum(raw: string): number {
  const text = raw.trim();
  if (text === "" || text === "-" || text === "." || text === "-.") return 0;
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
}

function toInputs(draft: Draft): RevInputs {
  return {
    buys: {
      squire: parseNum(draft.buys.squire),
      knight: parseNum(draft.buys.knight),
      paladin: parseNum(draft.buys.paladin),
      ascended: parseNum(draft.buys.ascended),
    },
    fundedPct: parseNum(draft.fundedPct),
    paidSharePct: parseNum(draft.paidSharePct),
    payoutModel: draft.payoutModel,
    customUsd: parseNum(draft.customUsd),
    customPct: parseNum(draft.customPct),
    costMode: draft.costMode,
    mirrorM: parseNum(draft.mirrorM),
    revivePct: parseNum(draft.revivePct),
    otherCosts: parseNum(draft.otherCosts),
  };
}

function sameAsCurrent(draft: Draft): boolean {
  const inputs = toInputs(draft);
  return (
    TIER_IDS.every((id) => inputs.buys[id] === DEFAULT_INPUTS.buys[id]) &&
    inputs.fundedPct === DEFAULT_INPUTS.fundedPct &&
    inputs.paidSharePct === DEFAULT_INPUTS.paidSharePct &&
    inputs.payoutModel === DEFAULT_INPUTS.payoutModel &&
    inputs.customUsd === DEFAULT_INPUTS.customUsd &&
    inputs.customPct === DEFAULT_INPUTS.customPct &&
    inputs.costMode === DEFAULT_INPUTS.costMode &&
    inputs.mirrorM === DEFAULT_INPUTS.mirrorM &&
    inputs.revivePct === DEFAULT_INPUTS.revivePct &&
    inputs.otherCosts === DEFAULT_INPUTS.otherCosts
  );
}

function modelLabel(model: PayoutModel): string {
  return PAYOUTS.find((item) => item.id === model)?.label ?? model;
}

export function Rev() {
  const [draft, setDraft] = useState<Draft>(INITIAL_DRAFT);
  useEffect(() => {
    const previous = document.title;
    document.title = "Garuda rev and cost projection model";
    return () => {
      document.title = previous;
    };
  }, []);

  const inputs = toInputs(draft);
  const scenario = project(inputs);
  const share = netByPaidShare(inputs);
  const markerPct = currentPayoutPctOfSize(inputs);
  const breakevenPct = breakevenPayoutPctOfSize(inputs);
  const payoutMax = payoutAxisMax(breakevenPct, markerPct);
  const payoutCurve = netByPayoutPct(inputs, payoutMax);
  const current = sameAsCurrent(draft);
  const today = inputs.costMode === "today";

  const setBuy = (id: TierId, value: string) => setDraft((prev) => ({ ...prev, buys: { ...prev.buys, [id]: value } }));

  const shareGuides = [{ x: inputs.paidSharePct, label: `Now ${formatPct(clampPct(inputs.paidSharePct), 0)}` }];
  const payoutGuides = [
    ...(breakevenPct == null ? [] : [{ x: breakevenPct, label: `Breakeven ${formatBePct(breakevenPct)}`, dashed: true }]),
    ...(markerPct == null ? [] : [{ x: markerPct, label: `${modelLabel(inputs.payoutModel)} ${formatBePct(markerPct)}` }]),
  ];

  return (
    <main className="pg-rev" data-testid="rev">
      <div className="eyebrow">Internal model</div>
      <h1 className="pt">Garuda rev and cost projection model</h1>
      <p className="rev-lede">
        Challenge fees against payouts, for the buys you type. A percent field is a plain number: 5 means 5%, not 0.05.
        The 5% pass rate is Anthony&apos;s assumption, not a measured rate. Demo $5,000 is free and left out. This is not a forecast.
      </p>
      <div className="rev-kicker">
        <span><strong>{current ? "Current" : "Edited"}</strong> {current ? "defaults" : "inputs changed"}</span>
        <span><strong>{today ? "Live" : "What-if"}</strong> {today ? "routing OFF" : inputs.costMode === "routing" ? "routing ON" : "stacked"}</span>
        <span>Pass rate <strong>{formatPct(clampPct(inputs.fundedPct), 0)}</strong> assumption</span>
      </div>

      <section className="rev-cards" aria-live="polite" aria-label="Scenario totals">
        <Card label="Revenue" value={formatUsd(scenario.revenue)} testId="rev-revenue" note="Buys at full fee, revives at 80%" />
        <Card
          label="Total cost"
          value={formatUsd(scenario.totalCost)}
          testId="rev-total-cost"
          note={costNote(scenario.costPerFunded, scenario.otherCosts, today)}
        />
        <Card
          label="Net"
          value={formatUsd(scenario.net)}
          testId="rev-net"
          tone={scenario.net < 0 ? "neg" : "pos"}
          note={today ? "Fees minus payouts" : "Fees minus payouts and venue"}
        />
        <Card label="Funded" value={formatCount(scenario.funded)} testId="rev-funded" note={`${formatCount(scenario.paid)} paid · ${formatCount(scenario.unpaid)} at the 6% floor`} />
        <Card
          label="Net per challenge"
          value={scenario.netPerChallenge == null ? "—" : formatUsd(scenario.netPerChallenge)}
          testId="rev-per-challenge"
          note={scenario.buys > 0 ? `${formatCount(scenario.buys)} buys` : "Type buys"}
        />
        <Card
          label="Margin"
          value={scenario.marginPct == null ? "—" : formatPct(scenario.marginPct, 1)}
          testId="rev-margin"
          tone={scenario.marginPct == null ? undefined : scenario.marginPct < 0 ? "neg" : "pos"}
          note="Net / revenue"
        />
      </section>

      <div className="rev-grid">
        <form
          className="rev-panel"
          data-testid="rev-form"
          onSubmit={(e) => e.preventDefault()}
        >
          <p className={today ? "rev-flag live" : "rev-flag whatif"} data-testid="rev-mode-flag">
            {today
              ? "Today is the live picture. Routing is OFF, so a drawdown does not cost cash. Routing ON and stacked are what-ifs."
              : "This is a what-if. The live product is routing OFF. Today is the cash picture."}
          </p>

          <h2>Buys</h2>
          <p className="rev-hint">Challenge buys only. Nothing here is a day, a month, or a year until you decide the counts.</p>
          <div className="rev-buys">
            {TIERS.map((tier) => (
              <NumField
                key={tier.id}
                label={tier.name}
                value={draft.buys[tier.id]}
                testId={`rev-buys-${tier.id}`}
                hint={`${formatUsd(tier.size)} · fee ${formatUsd(tier.fee)}`}
                onChange={(value) => setBuy(tier.id, value)}
              />
            ))}
          </div>

          <div className="rev-sec">
            <h2>Pass, payout, revive</h2>
            <NumField
              label="Funded %"
              suffix="%"
              value={draft.fundedPct}
              testId="rev-funded-pct"
              hint="5 means 5%. Anthony's assumption, not observed data."
              slider={{ min: 0, max: 100, step: 0.1 }}
              onChange={(value) => setDraft((prev) => ({ ...prev, fundedPct: value }))}
            />
            <NumField
              label="Paid share %"
              suffix="%"
              value={draft.paidSharePct}
              testId="rev-paid-share"
              hint="Share of funded accounts that get the payout. The rest hit the 6% floor and are not paid."
              slider={{ min: 0, max: 100, step: 1 }}
              onChange={(value) => setDraft((prev) => ({ ...prev, paidSharePct: value }))}
            />
            <fieldset>
              <legend className="lbl">Payout model</legend>
              <div className="rev-choices" role="group" aria-label="Payout model">
                {PAYOUTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={draft.payoutModel === item.id}
                    data-testid={`rev-model-${item.id}`}
                    onClick={() => setDraft((prev) => ({ ...prev, payoutModel: item.id }))}
                  >
                    {item.label}
                    <small>{item.hint}</small>
                  </button>
                ))}
              </div>
              <p className="rev-hint">A3 is three level-ups then a breach: Squire $800, Knight $1,400, Paladin $2,200, Ascended $3,600. Not a flat percent of the original size.</p>
            </fieldset>
            {draft.payoutModel === "customUsd" && (
              <NumField
                label="Custom payout $"
                suffix="$"
                value={draft.customUsd}
                testId="rev-custom-usd"
                hint="Same dollars on every paid account, on every tier."
                onChange={(value) => setDraft((prev) => ({ ...prev, customUsd: value }))}
              />
            )}
            {draft.payoutModel === "customPct" && (
              <NumField
                label="Custom payout % of size"
                suffix="%"
                value={draft.customPct}
                testId="rev-custom-pct"
                hint="5 means 5% of that tier's starting size."
                slider={{ min: 0, max: 30, step: 0.1 }}
                onChange={(value) => setDraft((prev) => ({ ...prev, customPct: value }))}
              />
            )}
            <NumField
              label="Revive rate %"
              suffix="%"
              value={draft.revivePct}
              testId="rev-revive"
              hint="Share of failed buyers who buy one revive, at 80% of the fee. Unknown, so the default is 0."
              slider={{ min: 0, max: 100, step: 1 }}
              onChange={(value) => setDraft((prev) => ({ ...prev, revivePct: value }))}
            />
          </div>

          <div className="rev-sec">
            <h2>Costs</h2>
            <div className="rev-modes" role="group" aria-label="Cost mode">
              {COSTS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={draft.costMode === item.id}
                  data-testid={`rev-mode-${item.id}`}
                  onClick={() => setDraft((prev) => ({ ...prev, costMode: item.id }))}
                >
                  {item.label}
                  <small>{item.hint}</small>
                </button>
              ))}
            </div>
            {draft.costMode === "routing" && (
              <NumField
                label="Mirror m"
                value={draft.mirrorM}
                testId="rev-mirror"
                hint="Code default is 0.1. Only used in the Routing ON what-if."
                slider={{ min: 0, max: 1, step: 0.01 }}
                onChange={(value) => setDraft((prev) => ({ ...prev, mirrorM: value }))}
              />
            )}
            <NumField
              label="Other costs $"
              suffix="$"
              value={draft.otherCosts}
              testId="rev-other"
              hint="Not from any source. Infra, KYC, gas, mint, support, team. Stays $0 until you type a number."
              onChange={(value) => setDraft((prev) => ({ ...prev, otherCosts: value }))}
            />
          </div>

          <button type="button" className="btn btn-ghost btn-sm rev-reset" data-testid="rev-reset" onClick={() => setDraft(INITIAL_DRAFT)}>
            Reset to Current
          </button>
        </form>

        <div className="rev-charts">
          <TierColumnChart scenario={scenario} />
          <MoneyLineChart
            testId="rev-chart-share"
            title="Net across the paid share"
            hint="Same book, from nobody paid to everyone paid. Unpaid funded accounts sit on the 6% floor."
            points={share.map((point) => ({ x: point.paidSharePct, y: point.net }))}
            xMax={100}
            xTickSuffix="%"
            guides={shareGuides}
            aria={`Net from ${formatUsd(share[0]?.net ?? 0)} at 0% paid to ${formatUsd(share[share.length - 1]?.net ?? 0)} at 100% paid. Now ${formatUsd(scenario.net)}.`}
          />
          <MoneyLineChart
            testId="rev-chart-payout"
            title="Net by payout percent of size"
            hint={
              breakevenPct == null
                ? "Payout size does not move net on this book, so there is no breakeven line."
                : "One payout percent of starting size on every paid account. The dashed line is where this curve crosses zero."
            }
            points={payoutCurve.map((point) => ({ x: point.pctOfSize, y: point.net }))}
            xMax={payoutMax}
            xTickSuffix="%"
            guides={payoutGuides}
            aria={
              breakevenPct == null
                ? "Payout percent does not move net on this book."
                : `Net crosses zero at ${formatBePct(breakevenPct)} of starting size.`
            }
          />
        </div>
      </div>

      <section className="rev-table-wrap" data-testid="rev-table">
        <header>
          <b>Per tier</b>
          <span>Breakeven is revenue per funded account, or the fee divided by the funded percent when that tier has no buys.</span>
        </header>
        <table className="tbl rev-table">
          <thead>
            <tr>
              <th>Tier</th>
              <th className="r">Buys</th>
              <th className="r">Revives</th>
              <th className="r">Funded</th>
              <th className="r">Paid</th>
              <th className="r">Unpaid at 6%</th>
              <th className="r">Payout / paid</th>
              <th className="r">Revenue</th>
              <th className="r">Payout cost</th>
              <th className="r">Drawdown / venue</th>
              <th className="r">Cost</th>
              <th className="r">Net</th>
              <th className="r">Breakeven / funded</th>
              <th className="r">Breakeven % of size</th>
            </tr>
          </thead>
          <tbody>
            {scenario.tiers.map((tier) => (
              <tr key={tier.id} data-testid={`rev-row-${tier.id}`}>
                <td>
                  {tier.name}
                  <small>{formatUsd(tier.size)} · fee {formatUsd(tier.fee)} · revive {formatUsd(tier.reviveFee)}</small>
                </td>
                <td className="r">{formatCount(tier.buys)}</td>
                <td className="r">{formatCount(tier.revives)}</td>
                <td className="r">{formatCount(tier.funded)}</td>
                <td className="r">{formatCount(tier.paid)}</td>
                <td className="r">{formatCount(tier.unpaid)}</td>
                <td className="r">{formatUsd(tier.payoutPerPaid)}</td>
                <td className="r">{formatUsd(tier.revenue)}</td>
                <td className="r">{formatUsd(tier.payoutCost)}</td>
                <td className="r">{formatUsd(tier.venueCost)}</td>
                <td className="r">{formatUsd(tier.cost)}</td>
                <td className={tier.net < 0 ? "r neg" : "r"}>{formatUsd(tier.net)}</td>
                <td className="r">{tier.breakevenPerFunded == null ? "—" : formatUsd(tier.breakevenPerFunded)}</td>
                <td className="r" data-testid={`rev-be-${tier.id}`}>{formatBePct(tier.breakevenPctOfSize)}</td>
              </tr>
            ))}
            <tr className="tot">
              <td>Book</td>
              <td className="r">{formatCount(scenario.buys)}</td>
              <td className="r">{formatCount(scenario.revives)}</td>
              <td className="r">{formatCount(scenario.funded)}</td>
              <td className="r">{formatCount(scenario.paid)}</td>
              <td className="r">{formatCount(scenario.unpaid)}</td>
              <td className="r" />
              <td className="r">{formatUsd(scenario.revenue)}</td>
              <td className="r">{formatUsd(scenario.payoutCost)}</td>
              <td className="r">{formatUsd(scenario.venueCost)}</td>
              <td className="r">{formatUsd(scenario.totalCost)}</td>
              <td className={scenario.net < 0 ? "r neg" : "r"}>{formatUsd(scenario.net)}</td>
              <td className="r">{scenario.funded > 0 ? formatUsd(scenario.revenue / scenario.funded) : "—"}</td>
              <td className="r">—</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="rev-notes" data-testid="rev-notes">
        <h2>Notes</h2>
        <ul>
          <li>
            <b>Today versus routing on.</b> Funded accounts are simulated, and routing is off, so the 6% floor costs nothing in cash.
            Today&apos;s only cash cost is the payout. Routing ON mirrors the trader&apos;s position times m (the code default is 0.1) into a firm account:
            the firm pays the trader, loses m times the 6% at the breach, and keeps m times the gross that was paid out. Stacked worst case is the payout
            plus the full 6%, with no venue gain. Both of those are what-ifs. The live product is routing OFF.
          </li>
          <li>
            <b>A0 through A3 are assumptions</b> about how much a funded trader is paid before the account ends. They are not observed payouts.
            A0 breaches before any payout. A1 is one payout at the level-up line, 4% of starting size. A2 is 8% of starting size.
            A3 is three level-ups and then a breach, 80% of 5% of each of those three level sizes.
          </li>
          <li>
            <b>Paid versus the 6% mix.</b> Paid share is the slice of funded accounts that receive the payout above. The rest breach on the 6% floor and are not paid.
            In Today that unpaid breach is $0. In the routing and stacked what-ifs, the floor still shows up as venue cost.
          </li>
          <li>
            <b>Breakeven today is about 15.6–16% of starting size</b> at a 5% pass rate: Squire 15.6%, Knight 15.8%, Paladin 15.867%, Ascended 16.0%.
            That is about 20 challenge fees per funded account. At 5%, the stacked what-if (payout and the full 6%, no offset) breaks even nearer 9.6–10% of size.
          </li>
          <li>
            <b>Revive.</b> A revive is 20% off the fee and starts a new challenge. The rate is unknown, so it defaults to 0.
            Failed buyers who revive add revenue at 80% of the fee and can pass too.
          </li>
          <li>
            <b>Level-up tail.</b> These are minimums the rule requires, not a forecast. Ascended stays at $25k, so there is no further level-up tail there ({formatUsd(TAIL.ascendedPaid)} paid, {formatUsd(TAIL.ascendedGross)} gross). Squire all the way to Ascended is {formatUsd(TAIL.squirePathPaid)} paid ({formatUsd(TAIL.squirePathGross)} gross).
          </li>
          <li>
            <b>Unknown opex is not modeled.</b> Infra, KYC, gas, mint, support, and team are not in any source. Other costs stays $0 until you type a number.
            Demo $5,000 is free and excluded.
          </li>
          <li>
            <b>5% is an assumption.</b> There is no live pass rate on this page. The totals are only for the buys you type. They are not a volume forecast and not a time forecast.
          </li>
        </ul>
        <p className="rev-src">
          Rules and prices as of 1 Dec 2026. Squire $5,000 / $39, Knight $10,000 / $79, Paladin $15,000 / $119, Ascended $25,000 / $200. Revive is 80% of the fee.
        </p>
      </section>
    </main>
  );
}

function Card({ label, value, note, testId, tone }: { label: string; value: string; note: string; testId: string; tone?: "pos" | "neg" }) {
  return (
    <article className="rev-card">
      <span className="lbl">{label}</span>
      <b className={tone} data-testid={testId}>{value}</b>
      <em>{note}</em>
    </article>
  );
}

function NumField({
  label,
  value,
  onChange,
  testId,
  hint,
  suffix,
  slider,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
  hint?: string;
  suffix?: string;
  slider?: { min: number; max: number; step: number };
}) {
  const id = testId;
  const parsed = parseNum(value);
  const sliderValue = slider ? Math.min(slider.max, Math.max(slider.min, parsed)) : 0;
  return (
    <div className="rev-field">
      <label htmlFor={id}>{label}</label>
      <span className="rev-in">
        <input
          id={id}
          data-testid={testId}
          inputMode="decimal"
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            if (next === "" || /^\d*\.?\d*$/.test(next)) onChange(next);
          }}
        />
        {suffix && <i>{suffix}</i>}
      </span>
      {slider && (
        <input
          type="range"
          min={slider.min}
          max={slider.max}
          step={slider.step}
          value={sliderValue}
          aria-label={label}
          data-testid={`${testId}-slider`}
          onChange={(e) => onChange(trimSlider(e.target.value))}
        />
      )}
      {hint && <small>{hint}</small>}
    </div>
  );
}

function costNote(perFunded: number | null, other: number, today: boolean): string {
  const head = perFunded == null ? "No funded accounts" : `${formatUsd(perFunded)} trading cost per funded`;
  const tail = other > 0 ? ` · other ${formatUsd(other)}` : today ? " · routing OFF" : "";
  return head + tail;
}

function clampPct(n: number): number {
  return Math.min(100, Math.max(0, n));
}

function trimSlider(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return String(Math.round(n * 1000) / 1000);
}
