import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { limitTone, type MeterTone } from "../lib/deskMeters";

/**
 * Mockups only. /m/desk-preview?v=a|b&state=hot&sheet=1
 * Does not replace the desk meters. Numbers are a fixture so the two layouts can be compared.
 */

interface Meter {
  label: string;
  value: string;
  pct: number;
  /** Loss limits change colour. The profit target stays green as it fills. */
  limit: boolean;
}

interface Fixture {
  balance: string;
  meters: Meter[];
  days: string;
  best: string;
  flat: string;
  dailyBuffer: string;
  drawdownBuffer: string;
}

const NORMAL: Fixture = {
  balance: "$4,999.81",
  meters: [
    { label: "Target", value: "$0/$500", pct: 0, limit: false },
    { label: "Drawdown", value: "$0/$300", pct: 0, limit: true },
    { label: "Daily", value: "$0/$150", pct: 0, limit: true },
  ],
  days: "1 / 3",
  best: "No profit yet",
  flat: "1 open",
  dailyBuffer: "$150",
  drawdownBuffer: "$300",
};

/** Daily at 92% of the server limit (red). Drawdown stays under 70% because the 3% daily limit is hit first. */
const HOT: Fixture = {
  balance: "$4,862.00",
  meters: [
    { label: "Target", value: "$0/$500", pct: 0, limit: false },
    { label: "Drawdown", value: "$138/$300", pct: 0.46, limit: true },
    { label: "Daily", value: "$138/$150", pct: 0.92, limit: true },
  ],
  days: "1 / 3",
  best: "No profit yet",
  flat: "1 open",
  dailyBuffer: "$12",
  drawdownBuffer: "$162",
};

function toneOf(m: Meter): MeterTone {
  return m.limit ? limitTone(m.pct) : "ok";
}

function MiniBar({ pct, tone }: { pct: number; tone: MeterTone }) {
  return (
    <span className={`proto-bar proto-tone-${tone}`} role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${Math.min(100, Math.max(0, pct * 100))}%` }} />
    </span>
  );
}

function AccountChip() {
  return (
    <button type="button" className="proto-acct" data-testid="proto-account">
      <span className="proto-badge">EVAL</span>
      <b>$5k</b>
      <span className="proto-id">00d4</span>
    </button>
  );
}

function StripA({ fx, onStats }: { fx: Fixture; onStats: () => void }) {
  return (
    <div className="proto-a" data-testid="proto-strip-a">
      <AccountChip />
      <div className="proto-a-seg">
        <span>Balance</span>
        <b>{fx.balance}</b>
      </div>
      {fx.meters.map((m) => {
        const tone = toneOf(m);
        return (
          <div key={m.label} className={`proto-a-seg proto-tone-${tone}`} data-testid={`proto-${m.label.toLowerCase()}`} data-tone={tone}>
            <span>{m.label}</span>
            <MiniBar pct={m.pct} tone={tone} />
            <b>{m.value}</b>
          </div>
        );
      })}
      <button type="button" className="proto-stats" data-testid="proto-stats" onClick={onStats}>Stats</button>
    </div>
  );
}

function StripB({ fx, onStats }: { fx: Fixture; onStats: () => void }) {
  return (
    <div className="proto-b" data-testid="proto-strip-b">
      <AccountChip />
      <div className="proto-b-chip">
        <span>Balance</span>
        <b>{fx.balance}</b>
      </div>
      {fx.meters.map((m) => {
        const tone = toneOf(m);
        return (
          <div key={m.label} className={`proto-b-chip proto-tone-${tone}`} data-testid={`proto-${m.label.toLowerCase()}`} data-tone={tone}>
            <span>{m.label}</span>
            <MiniBar pct={m.pct} tone={tone} />
            <b>{m.value}</b>
          </div>
        );
      })}
      <button type="button" className="proto-b-chip proto-stats" data-testid="proto-stats" onClick={onStats}>Stats</button>
    </div>
  );
}

function Detail({ fx, onClose }: { fx: Fixture; onClose: () => void }) {
  return (
    <div className="proto-sheet-wrap" data-testid="proto-sheet">
      <button type="button" className="proto-backdrop" aria-label="Close" onClick={onClose} />
      <div className="proto-sheet" role="dialog" aria-label="Stats">
        <div className="proto-sheet-hd">
          <b>Stats</b>
          <button type="button" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="proto-sheet-body">
          <div className="proto-row"><span>Equity</span><b>{fx.balance}</b></div>
          {fx.meters.map((m) => (
            <div key={m.label} className={`proto-row proto-tone-${toneOf(m)}`}>
              <span>{m.label === "Target" ? "Profit target" : m.label === "Daily" ? "Daily loss" : "Max drawdown"}</span>
              <MiniBar pct={m.pct} tone={toneOf(m)} />
              <b>{m.value}</b>
            </div>
          ))}
          <div className="proto-row"><span>Daily buffer</span><b>{fx.dailyBuffer}</b></div>
          <div className="proto-row"><span>Drawdown buffer</span><b>{fx.drawdownBuffer}</b></div>
          <div className="proto-row"><span>Trading days</span><b>{fx.days}</b></div>
          <div className="proto-row"><span>Best day</span><b>{fx.best}</b></div>
          <div className="proto-row"><span>Open positions</span><b>{fx.flat}</b></div>
          <p className="proto-note">Same figures the terminal already shows. Closed profit is the only profit that counts toward the target.</p>
        </div>
      </div>
    </div>
  );
}

/** Side-by-side layouts are separate URLs so each screenshot is one 424px desk. */
export function DeskBarPreview() {
  const [params] = useSearchParams();
  const variant = params.get("v") === "b" ? "b" : "a";
  const hot = params.get("state") === "hot";
  const fx = hot ? HOT : NORMAL;
  const [open, setOpen] = useState(params.get("sheet") === "1");
  const tag = variant === "a" ? "Variant A · one strip" : "Variant B · scrolling chips";
  return (
    <main className="desk-proto" data-testid="desk-bar-preview" data-variant={variant} data-state={hot ? "hot" : "ok"}>
      <p className="proto-tag">{tag}{hot ? " · near limit" : " · normal"}</p>
      {variant === "a" ? <StripA fx={fx} onStats={() => setOpen(true)} /> : <StripB fx={fx} onStats={() => setOpen(true)} />}
      <section className="proto-desk" aria-hidden>
        <div className="proto-mkt"><span>SOL-PERP</span><b>93.06</b><em>+0.4%</em></div>
        <div className="proto-chart" />
        <div className="proto-pos">Position · SOL long · 5 · +$12.40</div>
      </section>
      {open && <Detail fx={fx} onClose={() => setOpen(false)} />}
    </main>
  );
}
