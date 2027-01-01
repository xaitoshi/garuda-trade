import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { api, errorText } from "../lib/api";
import {
  activityStats,
  countText,
  pctText,
  projectGoalRevenue,
  rangeSum,
  shortDate,
  stageFill,
  usdText,
  type AdminFunnel,
  type FunnelDevice,
  type FunnelRange,
} from "../lib/adminFunnel";

const RANGES: FunnelRange[] = ["7d", "30d", "90d"];
const DEVICES: { id: FunnelDevice; label: string }[] = [
  { id: "all", label: "All" },
  { id: "desktop", label: "Desktop" },
  { id: "phone", label: "Phone" },
];

const ON = "#f4f4f5";
const DIM = "rgba(255,255,255,.14)";

function FunnelDashes({ data, hover }: { data: AdminFunnel; hover: number | null }) {
  const cols = 56;
  const rows = 22;
  const peak = Math.max(1, ...data.stages.map((s) => s.count ?? 0));
  const fills = data.stages.map((s) => stageFill(s.count, peak));
  const dropAt = data.dropOff ? data.stages.findIndex((s) => s.id === data.dropOff!.stage) : -1;
  const w = 560;
  const h = 220;
  const dashes: { x: number; y: number; on: boolean; drop: boolean; dim: boolean }[] = [];
  for (let c = 0; c < cols; c++) {
    const t = c / (cols - 1);
    const pos = t * (fills.length - 1);
    const i = Math.min(fills.length - 2, Math.floor(pos));
    const f = pos - i;
    const fill = fills[i]! * (1 - f) + fills[i + 1]! * f;
    const lit = Math.round(fill * rows);
    const stage = Math.round(pos);
    for (let r = 0; r < rows; r++) {
      const on = rows - 1 - r < lit;
      const drop = on && dropAt >= 0 && stage === dropAt + 1;
      const dim = hover !== null && stage !== hover;
      dashes.push({ x: 8 + c * 9.6, y: 8 + r * 9.4, on, drop, dim });
    }
  }
  return (
    <svg className="fb-funnel" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Trader funnel" data-testid="funnel-dashes">
      {dashes.map((d, i) => (
        <circle
          key={i}
          cx={d.x + 2.6}
          cy={d.y + 3.2}
          r={d.drop ? 2.5 : 2.4}
          fill={d.drop ? "none" : d.on ? ON : DIM}
          stroke={d.drop ? ON : "none"}
          strokeWidth={d.drop ? 1.2 : 0}
          opacity={d.dim ? 0.22 : d.on || d.drop ? 0.95 : 0.7}
          style={{ transition: "opacity .35s ease, fill .35s ease" }}
        />
      ))}
    </svg>
  );
}

function AreaDashes({
  values,
  labels,
  select,
  onSelect,
}: {
  values: number[];
  labels: string[];
  select: [number, number] | null;
  onSelect: (range: [number, number] | null) => void;
}) {
  const cols = Math.max(values.length, 1);
  const rows = 16;
  const peak = Math.max(1, ...values);
  const drag = useRef<{ a: number } | null>(null);
  const idx = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    return Math.max(0, Math.min(cols - 1, Math.floor(x * cols)));
  };
  return (
    <svg
      className="fb-chart"
      viewBox="0 0 560 180"
      data-testid="funnel-accounts-chart"
      onPointerDown={(e) => {
        drag.current = { a: idx(e) };
        onSelect([drag.current.a, drag.current.a]);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        onSelect([drag.current.a, idx(e)]);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
    >
      {values.map((v, c) => {
        const lit = Math.round((v / peak) * rows);
        const inSel = !select || (c >= Math.min(select[0], select[1]) && c <= Math.max(select[0], select[1]));
        return Array.from({ length: rows }, (_, r) => {
          const on = rows - 1 - r < lit;
          return (
            <circle
              key={`${c}-${r}`}
              cx={10 + c * (540 / cols) + Math.max(3, 540 / cols - 3) / 2}
              cy={8 + r * 9.2 + 3}
              r={2.3}
              fill={on ? ON : DIM}
              opacity={inSel ? (on ? 0.95 : 0.55) : 0.18}
            />
          );
        });
      })}
      {labels.filter((_, i) => i === 0 || i === labels.length - 1 || i === Math.floor(labels.length / 2)).map((lb) => {
        const i = labels.indexOf(lb);
        return (
          <text key={lb + i} x={10 + i * (540 / cols)} y={172} fill="#6d6f76" fontSize="10">
            {shortDate(lb)}
          </text>
        );
      })}
    </svg>
  );
}

const PROJECTED = "rgba(244,244,245,.38)";

function GoalDashes({
  daily,
  goal,
  growth,
  windowFrom,
  windowTo,
}: {
  daily: AdminFunnel["revenue"]["daily"];
  goal: number;
  growth: number;
  windowFrom: string;
  windowTo: string;
}) {
  const projection = projectGoalRevenue({ daily, goalUsd: goal, growthPct: growth, windowFrom, windowTo });
  const cols = 56;
  const rows = 16;
  const peak = projection.scaleUsd;
  const goalRow = Math.max(0, Math.min(rows - 1, rows - Math.round((goal / peak) * rows)));
  const actualShare = Math.max(0, Math.min(1, projection.actualUsd / goal));
  const projectedShare = Math.max(actualShare, Math.min(1, projection.projectedEndUsd / goal));
  const pct = Math.round((projection.projectedEndUsd / goal) * 1000) / 10;
  return (
    <div>
      <svg className="fb-chart" viewBox="0 0 560 180" data-testid="funnel-goal-chart" aria-label="Revenue versus goal">
        {Array.from({ length: cols }, (_, c) => {
          const idx = projection.series.length ? Math.min(projection.series.length - 1, Math.round((c / Math.max(1, cols - 1)) * (projection.series.length - 1))) : 0;
          const point = projection.series[idx];
          const value = point?.cumulativeUsd ?? 0;
          const lit = Math.round((value / peak) * rows);
          const projected = point?.kind === "projected";
          return Array.from({ length: rows }, (_, r) => {
            const on = rows - 1 - r < lit;
            return (
              <circle
                key={`${c}-${r}`}
                cx={10 + c * (540 / cols) + Math.max(3, 540 / cols - 3) / 2}
                cy={8 + r * 9.2 + 3}
                r={2.3}
                fill={on ? (projected ? PROJECTED : ON) : DIM}
                opacity={on ? (projected ? 0.8 : 0.95) : 0.55}
              />
            );
          });
        })}
        <line x1={10} x2={550} y1={8 + goalRow * 9.2 + 3} y2={8 + goalRow * 9.2 + 3} stroke="rgba(244,244,245,.28)" strokeWidth="1" data-testid="funnel-goal-line" />
        {[windowFrom, projection.series.find((p) => p.kind === "projected")?.date ?? windowTo, windowTo]
          .filter((lb, i, all) => all.indexOf(lb) === i)
          .map((lb) => {
            const i = Math.max(0, projection.series.findIndex((p) => p.date === lb));
            const x = 10 + (projection.series.length <= 1 ? 0 : (i / (projection.series.length - 1)) * 540);
            return (
              <text key={lb} x={x} y={172} fill="#6d6f76" fontSize="10">
                {shortDate(lb)}
              </text>
            );
          })}
      </svg>
      <div className="fb-goalbar" data-testid="funnel-goal-bar" aria-label="Progress to the $100K goal">
        {Array.from({ length: 40 }, (_, i) => {
          const t = i / 40;
          const background = t < actualShare ? ON : t < projectedShare ? PROJECTED : DIM;
          return <i key={i} style={{ background }} />;
        })}
      </div>
      <p className="fb-sub" data-testid="funnel-goal-projection">
        Projected by 31 Mar: {usdText(projection.projectedEndUsd)} ({pct}% of goal)
        {projection.hitDate ? ` · hits $100K on ${shortDate(projection.hitDate)}` : ""}
      </p>
    </div>
  );
}

function Donut({ sources, hover, onHover }: { sources: AdminFunnel["sources"]; hover: string | null; onHover: (h: string | null) => void }) {
  const total = sources.reduce((s, r) => s + r.sessions, 0) || 1;
  const rings = 7;
  const dots = 48;
  const cx = 90;
  const cy = 90;
  return (
    <svg viewBox="0 0 180 180" width="180" height="180" data-testid="funnel-donut" role="img" aria-label="Visits by source">
      {Array.from({ length: rings }, (_, ring) =>
        Array.from({ length: dots }, (_, k) => {
          const frac = k / dots;
          let acc = 0;
          let host = sources[0]?.host ?? "direct";
          for (const s of sources) {
            acc += s.sessions / total;
            if (frac <= acc) {
              host = s.host;
              break;
            }
          }
          const a = frac * Math.PI * 2 - Math.PI / 2;
          const rad = 38 + ring * 7;
          const on = !hover || hover === host;
          return <circle key={`${ring}-${k}`} cx={cx + Math.cos(a) * rad} cy={cy + Math.sin(a) * rad} r={1.7} fill={on ? ON : DIM} opacity={on ? 0.95 : 0.28} />;
        }),
      )}
      <text x={cx} y={cy - 4} textAnchor="middle" fill="#F4F4F5" fontSize="18" fontFamily="Geist Pixel Circle, monospace">
        {total === 1 && sources.length === 0 ? 0 : sources.reduce((s, r) => s + r.sessions, 0)}
      </text>
      <text x={cx} y={cy + 14} textAnchor="middle" fill="#6d6f76" fontSize="10">
        sessions
      </text>
      <rect x="0" y="0" width="180" height="180" fill="transparent" onMouseLeave={() => onHover(null)} />
    </svg>
  );
}

function Heat({ days, hover, onHover }: { days: AdminFunnel["activity"]; hover: string | null; onHover: (d: string | null) => void }) {
  const peak = Math.max(1, ...days.map((d) => d.views));
  const weeks: AdminFunnel["activity"][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return (
    <div className="fb-heat" data-testid="funnel-heat" onMouseLeave={() => onHover(null)}>
      {weeks.map((w, wi) => (
        <div className="fb-heat-col" key={wi}>
          {w.map((d) => {
            const t = d.views / peak;
            const bg = d.views === 0 ? DIM : `rgba(244,244,245,${0.28 + t * 0.72})`;
            const estimated = Boolean(d.estimated);
            return (
              <i
                key={d.date}
                title={`${d.date}: ${estimated ? "~" : ""}${d.views} views${estimated ? " (estimated)" : ""}`}
                style={{
                  background: estimated ? "transparent" : hover && hover !== d.date ? "rgba(255,255,255,.08)" : bg,
                  boxShadow: estimated ? "inset 0 0 0 1px rgba(244,244,245,.55)" : undefined,
                  opacity: estimated ? 0.7 : 1,
                }}
                onMouseEnter={() => onHover(d.date)}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Admin trader funnel. Counts only: no wallets, emails or payouts. */
export function AdminFunnelBoard({ token }: { token: string }) {
  const [range, setRange] = useState<FunnelRange>("30d");
  const [device, setDevice] = useState<FunnelDevice>("all");
  const [data, setData] = useState<AdminFunnel | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hoverStage, setHoverStage] = useState<number | null>(null);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [srcHover, setSrcHover] = useState<string | null>(null);
  const [heatHover, setHeatHover] = useState<string | null>(null);
  const [heatMode, setHeatMode] = useState<"streak" | "longest" | "busiest">("busiest");
  const [growth, setGrowth] = useState(0);

  const load = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      setData((await api.admin(token, `/admin/funnel?range=${range}&device=${device}`)) as unknown as AdminFunnel);
      setSel(null);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }, [token, range, device]);

  useEffect(() => {
    void load();
  }, [load]);

  const accountSeries = useMemo(() => (data ? data.daily.map((d) => d.demo + d.free + d.paid) : []), [data]);
  const picked = data && sel ? rangeSum(data.daily, sel[0], sel[1]) : data ? rangeSum(data.daily, 0, data.daily.length - 1) : null;
  const heat = data ? activityStats(data.activity) : null;
  const finish = data?.finishPct;
  const first = data?.stages[0];
  const last = data?.stages[4];

  return (
    <section className="panel funnel-board" data-testid="admin-funnel">
      <div className="fb-top">
        <h2>Trader funnel</h2>
        <div className="fb-seg" role="group" aria-label="Date range">
          {RANGES.map((r) => (
            <button key={r} type="button" className={range === r ? "on" : ""} aria-pressed={range === r} data-testid={`funnel-range-${r}`} onClick={() => setRange(r)}>
              {r}
            </button>
          ))}
        </div>
        <div className="fb-seg" role="group" aria-label="Device">
          {DEVICES.map((d) => (
            <button key={d.id} type="button" className={device === d.id ? "on" : ""} aria-pressed={device === d.id} data-testid={`funnel-device-${d.id}`} onClick={() => setDevice(d.id)}>
              {d.label}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" data-testid="funnel-refresh" disabled={busy} onClick={() => void load()}>
          {busy ? "Loading…" : "Refresh"}
        </button>
      </div>
      {err && <p className="fb-err" data-testid="funnel-error">{err}</p>}
      {!data && !err && <p className="fb-sub">Loading funnel…</p>}
      {data && (
        <>
          <div className="fb-card" data-testid="funnel-hero">
            <div className="fb-kicker">
              <div>
                <b>Traffic to paid</b>
                <span>Last {data.days} days · Singapore time</span>
              </div>
            </div>
            <div className="fb-hero-row">
              <div className="fb-hero" data-testid="funnel-finish">
                {finish === null ? "—" : `${finish}%`}
                <small>finish</small>
              </div>
              {data.dropOff && <span className="fb-pill" data-testid="funnel-drop">{data.dropOff.label}</span>}
            </div>
            <p className="fb-sub">
              {last?.tracked ? countText(last.count) : "untracked"} paid of {first?.tracked ? countText(first.count) : "untracked"} visitors
              {data.newWallets !== null ? ` · ${countText(data.newWallets)} new wallet sign-ins` : ""}
            </p>
            {data.notes.filter((n) => n.startsWith("incl.") || n.startsWith("Server-log")).map((n) => (
              <p className="fb-note" key={n} data-testid="funnel-estimate-note">{n}</p>
            ))}
            <FunnelDashes data={data} hover={hoverStage} />
            <div className="fb-stages">
              {data.stages.map((s, i) => (
                <button key={s.id} type="button" className="fb-stage" data-testid={`funnel-stage-${s.id}`} onMouseEnter={() => setHoverStage(i)} onMouseLeave={() => setHoverStage(null)}>
                  <span>{s.label}</span>
                  <b>{countText(s.count, s.tracked)}</b>
                  <em>{s.tracked ? `${pctText(s.ofFirstPct)} · ${s.unit}` : "untracked"}</em>
                </button>
              ))}
            </div>
            <div className="fb-sub" style={{ marginTop: 10 }}>
              {data.steps.map((st) => (
                <span key={st.from + st.to} style={{ marginRight: 12 }}>
                  {st.dropPct === null ? "—" : `−${st.dropPct}%`}
                </span>
              ))}
            </div>
          </div>

          <div className="fb-grid">
            <div className="fb-card">
              <div className="fb-kicker">
                <div>
                  <b>Daily new accounts</b>
                  <span>Demo, free and paid · drag to add up days</span>
                </div>
              </div>
              <div className="fb-hero" style={{ fontSize: 36 }}>{picked ? countText(picked.demo + picked.free + picked.paid) : "0"}</div>
              <p className="fb-sub">{picked ? `${shortDate(picked.from)} – ${shortDate(picked.to)}` : ""}</p>
              <AreaDashes values={accountSeries} labels={data.daily.map((d) => d.date)} select={sel} onSelect={setSel} />
              <div className="fb-stats">
                <div className="fb-stat"><span>Demo</span><b className="fb-num">{picked ? countText(picked.demo) : "0"}</b></div>
                <div className="fb-stat"><span>Free</span><b className="fb-num">{picked ? countText(picked.free) : "0"}</b></div>
                <div className="fb-stat"><span>Paid</span><b className="fb-num">{picked ? countText(picked.paid) : "0"}</b></div>
              </div>
            </div>
            <div className="fb-card">
              <div className="fb-kicker">
                <div>
                  <b>Visits by source</b>
                  <span>Sessions in this range</span>
                </div>
              </div>
              <div className="fb-donut-wrap">
                <Donut sources={data.sources} hover={srcHover} onHover={setSrcHover} />
                <div className="fb-legend">
                  {data.sources.length === 0 && <p className="fb-sub">No visits in this range.</p>}
                  {data.sources.map((s) => (
                    <div key={s.host} className={`fb-leg${srcHover === s.host ? " on" : ""}`} onMouseEnter={() => setSrcHover(s.host)} onMouseLeave={() => setSrcHover(null)}>
                      <i />
                      <span>{s.host}</span>
                      <b>{s.sharePct}%</b>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="fb-grid2">
            <div className="fb-card">
              <div className="fb-kicker">
                <div>
                  <b>Revenue vs $100K</b>
                  <span>Net fulfilled orders · 1 Dec 2026 – 31 Mar 2027</span>
                </div>
                {data.revenue.tracked && (data.revenue.shortUsd ?? 0) > 0 && <span className="fb-pill" data-testid="funnel-short">{usdText(data.revenue.shortUsd)} short</span>}
              </div>
              <div className="fb-hero" style={{ fontSize: 36 }} data-testid="funnel-revenue">{usdText(data.revenue.netUsd)}</div>
              <p className="fb-sub">
                Goal {usdText(data.revenue.goalUsd)}
                {data.revenue.paceUsd !== null ? ` · pace ${usdText(data.revenue.paceUsd)}` : ""}
              </p>
              {data.revenue.tracked ? <GoalDashes daily={data.revenue.daily} goal={data.revenue.goalUsd} growth={growth} windowFrom={data.revenue.windowFrom} windowTo={data.revenue.windowTo} /> : <p className="fb-sub">Revenue is untracked on this server.</p>}
              <label className="fb-sub" style={{ display: "block", marginTop: 10 }}>
                Projection +{growth}%/week
                <input className="fb-slider" type="range" min={0} max={40} value={growth} data-testid="funnel-growth" onChange={(e) => setGrowth(Number(e.target.value))} />
              </label>
            </div>
            <div className="fb-card">
              <div className="fb-kicker">
                <div>
                  <b>Visit activity</b>
                  <span>Last 12 weeks of page views</span>
                </div>
              </div>
              {heat && (
                <>
                  <div className="fb-hero" style={{ fontSize: 32 }}>
                    {heatMode === "streak" ? `${heat.streak} days` : heatMode === "longest" ? `${heat.longest} days` : heat.busiestDow}
                    <small>{heatMode === "busiest" ? "is the busiest" : heatMode}</small>
                  </div>
                  <p className="fb-sub">{heatMode === "busiest" ? `${heat.busiestShare}% of views land then` : heat.recordDate ? `Record ${heat.record} views on ${shortDate(heat.recordDate)}` : "No views yet"}</p>
                </>
              )}
              <Heat days={data.activity} hover={heatHover} onHover={setHeatHover} />
              <div className="fb-stats">
                <button type="button" className="fb-stat" data-testid="funnel-heat-streak" onClick={() => setHeatMode("streak")}><span>Streak now</span><b className="fb-num">{heat ? `${heat.streak} days` : "—"}</b></button>
                <button type="button" className="fb-stat" data-testid="funnel-heat-longest" onClick={() => setHeatMode("longest")}><span>Longest</span><b className="fb-num">{heat ? `${heat.longest} days` : "—"}</b></button>
                <button type="button" className="fb-stat" data-testid="funnel-heat-busiest" onClick={() => setHeatMode("busiest")}><span>Busiest</span><b className="fb-num">{heat?.busiestDow ?? "—"}</b></button>
              </div>
            </div>
          </div>
          {data.notes.map((n) => (
            <p className="fb-note" key={n}>{n}</p>
          ))}
          <p className="fb-note">Counts only. No wallets, emails or payouts. Every figure is read from Garuda’s own stores.</p>
        </>
      )}
    </section>
  );
}
