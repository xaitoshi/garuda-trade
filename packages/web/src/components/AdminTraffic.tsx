import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../lib/api";
import { count, shortDate } from "../lib/adminStats";
import { chartBars, deviceLabel, historyBars, landingPeopleRows, landingRows, pctText, spentText, trafficTiles, type AdminLanding, type AdminTraffic as Traffic, type LandingLayout, type TrafficRange } from "../lib/adminTraffic";

/** Estimated traffic from the server logs before the first-party counter went live. Kept separate from the exact counts. */
function TrafficHistoryBlock({ history }: { history: Traffic["history"] }) {
  const days = history?.days ?? [];
  if (days.length === 0) return null;
  const H = 110;
  const { bars, max } = historyBars(days, CHART_W, H);
  return (
    <div data-testid="traffic-history" style={{ marginTop: 18, paddingTop: 14, borderTop: "1px dashed var(--line2)" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline", marginBottom: 8 }}>
        <b>Before tracking (estimated from server logs)</b>
        <span className="mute" style={{ fontSize: 12 }}>
          {shortDate(days[0]!.day)} to {shortDate(days[days.length - 1]!.day)} · estimated, not exact
        </span>
      </div>
      <svg viewBox={"0 0 " + CHART_W + " " + (H + 22)} role="img" aria-label="Estimated daily app visitors from server logs" data-testid="traffic-history-chart" style={{ width: "100%", display: "block" }}>
        <defs>
          <pattern id="traffic-history-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" style={{ fill: "var(--line2)" }} opacity={0.35} />
            <line x1="0" y1="0" x2="0" y2="6" style={{ stroke: "var(--fire)" }} strokeWidth={2} opacity={0.55} />
          </pattern>
        </defs>
        {bars.map((b, i) => (
          <g key={b.day}>
            <title>{b.label + ": ~" + count(b.appVisitors) + " app visitors (estimated)"}</title>
            <rect x={b.x} y={H - b.h} width={b.w} height={b.h} rx={2} fill="url(#traffic-history-hatch)" style={{ stroke: "var(--line2)" }} strokeWidth={1} />
            <text x={b.x + b.w / 2} y={H - b.h - 4} textAnchor="middle" fontSize={11} style={{ fill: "var(--mute)" }}>{count(b.appVisitors)}</text>
            {(i % 2 === 0 || i === bars.length - 1) && (
              <text x={b.x + b.w / 2} y={H + 16} textAnchor="middle" fontSize={11} style={{ fill: "var(--mute)" }}>{b.label}</text>
            )}
          </g>
        ))}
      </svg>
      <p className="mute" style={{ margin: "4px 0 10px", fontSize: 12 }}>
        Hatched bars: estimated app visitors per Singapore day (peak {count(max)}). Numbers above the bars are estimates.
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="verify-table" data-testid="traffic-history-table" style={{ marginTop: 4 }}>
          <thead>
            <tr>
              <th>Date</th>
              <th style={{ textAlign: "right" }}>App visitors (est.)</th>
              <th style={{ textAlign: "right" }}>Page loads (est.)</th>
              <th style={{ textAlign: "right" }}>Page-load visitors (est.)</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day} title={d.note ?? undefined}>
                <td style={{ whiteSpace: "nowrap" }}>{shortDate(d.day)}{d.note ? " *" : ""}</td>
                <td style={{ textAlign: "right" }}>{count(d.appVisitors)}</td>
                <td style={{ textAlign: "right" }}>{count(d.pageLoads)}</td>
                <td style={{ textAlign: "right" }}>{count(d.pageLoadIps)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {days.some((d) => d.note) && (
        <p className="mute" style={{ margin: "6px 0 0", fontSize: 11 }}>
          * {days.filter((d) => d.note).map((d) => shortDate(d.day) + ": " + d.note).join(" · ")}
        </p>
      )}
      <p className="mute" data-testid="traffic-history-caveat" style={{ margin: "8px 0 0", fontSize: 12 }}>
        Rough estimates: the server logs are shared with other sites, moving around inside the app is not counted, and the 13–14 Dec spike may include scrapers.
      </p>
    </div>
  );
}

const seg = (on: boolean) => (on ? "btn btn-fire btn-sm" : "btn btn-ghost btn-sm");
const CHART_W = 1000;
const CHART_H = 120;

function Table({ title, head, rows, empty, testId }: { title: string; head: string[]; rows: string[][]; empty: string; testId: string }) {
  return (
    <div data-testid={testId} style={{ minWidth: 0, overflowX: "auto" }}>
      <b style={{ fontSize: 13 }}>{title}</b>
      {rows.length === 0 ? (
        <p className="mute" style={{ margin: "6px 0 0", fontSize: 13 }}>{empty}</p>
      ) : (
        <table className="verify-table" style={{ marginTop: 6 }}>
          <thead><tr>{head.map((h, i) => <th key={h} style={i ? { textAlign: "right" } : undefined}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, n) => (
              <tr key={`${r[0]} ${n}`}>{r.map((c, i) => <td key={i} style={i ? { textAlign: "right", whiteSpace: "nowrap" } : { whiteSpace: "nowrap" }}>{c}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const PEOPLE_SHOWN = 25;
const when = (ts: number) => new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The home page: how many people reached each block, how many left there, and each visitor on their own row. */
function LandingBlock({ token, range, stamp }: { token: string; range: TrafficRange; stamp: number | undefined }) {
  const [layout, setLayout] = useState<LandingLayout>("all");
  const [data, setData] = useState<AdminLanding | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    api.admin(token, `/admin/landing?range=${range}&layout=${layout}`).then(
      (d) => { if (live) { setData(d as unknown as AdminLanding); setErr(null); } },
      (e) => { if (live) setErr(errorText(e)); },
    );
    return () => { live = false; };
  }, [token, range, layout, stamp]);
  return (
    <div data-testid="traffic-landing" style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--line2)" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
        <b style={{ marginRight: "auto" }}>Landing page</b>
        {([["all", "All"], ["pc", "PC"], ["phone", "Phone"]] as const).map(([k, label]) => (
          <button key={k} type="button" className={seg(layout === k)} aria-pressed={layout === k} data-testid={`landing-${k}`} onClick={() => setLayout(k)}>{label}</button>
        ))}
      </div>
      {err && <p className="dn">{err}</p>}
      {data && (
        <>
          <p className="mute" style={{ margin: "0 0 10px", fontSize: 13 }}>
            {count(data.totals.people)} unique visitors, {count(data.totals.visits)} visits, median {spentText(data.totals.medianSeconds)}. {count(data.totals.left)} left the site, {count(data.totals.wentOn)} went on{data.next.length ? `: ${data.next.map((n) => `${n.path} ${count(n.people)}`).join(", ")}` : ""}.
          </p>
          <Table testId="landing-blocks" title="By block" head={["Block", "Reached", "Left here", "Went on", "Median time"]} empty="No visits yet." rows={data.totals.people ? landingRows(data) : []} />
          <div style={{ height: 14 }} />
          <Table testId="landing-people" title="Each visitor" head={["Last seen", "Source", "Layout", "Visits", "Got to", "Time", "Where they left"]} empty="No visits yet." rows={landingPeopleRows(data, when).slice(0, all ? undefined : PEOPLE_SHOWN)} />
          {!all && data.people.length > PEOPLE_SHOWN && <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => setAll(true)}>Show all {count(data.people.length)}</button>}
        </>
      )}
    </div>
  );
}

/** Admin Traffic: first-party visits from our own beacon (docs/prd/admin-traffic.md). Counts only: no wallets, emails or IPs. */
export function AdminTraffic({ token }: { token: string }) {
  const [range, setRange] = useState<TrafficRange>("7d");
  const [data, setData] = useState<Traffic | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      setData((await api.admin(token, `/admin/traffic?range=${range}`)) as unknown as Traffic);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }, [token, range]);

  useEffect(() => {
    void load();
  }, [load]);

  const { bars, max } = data ? chartBars(data.daily, CHART_W, CHART_H) : { bars: [], max: 0 };
  const empty = data !== null && data.totals.views === 0;

  return (
    <section className="panel" data-testid="admin-traffic" style={{ padding: 16, margin: "12px 0 20px" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <b style={{ marginRight: "auto" }}>Traffic</b>
        <button type="button" className={seg(range === "7d")} aria-pressed={range === "7d"} data-testid="traffic-range-7d" onClick={() => setRange("7d")}>7d</button>
        <button type="button" className={seg(range === "30d")} aria-pressed={range === "30d"} data-testid="traffic-range-30d" onClick={() => setRange("30d")}>30d</button>
        <button type="button" className="btn btn-ghost btn-sm" data-testid="traffic-refresh" disabled={busy} onClick={() => void load()} style={{ marginLeft: 8 }}>{busy ? "Loading…" : "Refresh"}</button>
      </div>
      {err && <p className="dn" data-testid="traffic-error">{err}</p>}
      {!data && !err && <p className="mute">Loading traffic…</p>}
      {data && (
        <>
          <div className="admin-stats" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", margin: "0 0 14px" }} data-testid="traffic-tiles">
            {trafficTiles(data).map((t) => (
              <div key={t.label} className="panel" style={{ padding: 12 }}>
                <b>{t.value}</b>
                <span className="mute">{t.label}</span>
                {t.sub && <span className="mute" style={{ display: "block", fontSize: 11, marginTop: 2 }}>{t.sub}</span>}
              </div>
            ))}
          </div>
          {empty && <p className="empty-note" data-testid="traffic-empty">No visits recorded in this range yet. Counting starts when tracking goes live.</p>}
          <svg viewBox={`0 0 ${CHART_W} ${CHART_H + 22}`} role="img" aria-label={`Daily page views, last ${data.days} days`} data-testid="traffic-chart" style={{ width: "100%", display: "block" }}>
            {bars.map((b, i) => (
              <g key={b.date} data-testid={`traffic-bar-${b.date}`}>
                <title>{`${b.label}: ${count(b.views)} views, ${count(b.visitors)} visitors`}</title>
                <rect x={b.x} y={CHART_H - b.h} width={b.w} height={b.h} rx={2} style={{ fill: "var(--line2)" }} />
                <rect x={b.x} y={CHART_H - b.hv} width={b.w} height={b.hv} rx={2} style={{ fill: "var(--fire)" }} />
                {(data.days <= 7 || i % 5 === 0 || i === bars.length - 1) && (
                  <text x={i === bars.length - 1 && data.days > 7 ? b.x + b.w : b.x + b.w / 2} y={CHART_H + 16} textAnchor={i === bars.length - 1 && data.days > 7 ? "end" : "middle"} fontSize={data.days <= 7 ? 13 : 12} style={{ fill: "var(--mute)" }}>{b.label}</text>
                )}
              </g>
            ))}
          </svg>
          <p className="mute" style={{ margin: "4px 0 16px", fontSize: 12 }}>
            <span style={{ color: "var(--line2)" }}>■</span> page views (peak {count(max)}) · <span style={{ color: "var(--fire)" }}>■</span> unique visitors · Singapore days
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 18 }}>
            <Table testId="traffic-pages" title="Top pages" head={["Page", "Views", "Visitors"]} empty="No pages yet." rows={data.topPages.map((p) => [p.path, count(p.views), count(p.visitors)])} />
            <Table
              testId="traffic-referrers"
              title="Top referrers"
              head={["Site", "Sessions"]}
              empty="No outside referrers yet."
              rows={[...data.topReferrers.map((r) => [r.host, count(r.sessions)]), ...(data.directSessions ? [["Direct or unknown", count(data.directSessions)]] : [])]}
            />
            <Table testId="traffic-utm" title="UTM sources" head={["Source", "Sessions"]} empty="No tagged links used yet." rows={data.topUtmSources.map((u) => [u.source, count(u.sessions)])} />
            <Table testId="traffic-devices" title="Devices" head={["Device", "Sessions"]} empty="No sessions yet." rows={data.devices.map((d) => [deviceLabel(d.device), `${count(d.sessions)} · ${pctText(d.sharePct)}`])} />
          </div>
          <LandingBlock token={token} range={range} stamp={data.generatedAt} />
          <TrafficHistoryBlock history={data.history} />
        </>
      )}
      <p className="mute" style={{ marginTop: 14, marginBottom: 0, fontSize: 12 }}>
        Our own counter: no cookies, no third party, no IP addresses stored. Bots are filtered out. A visitor is counted once per day, so the same person on two days is two visitors. Counts only: no wallets or emails here.
      </p>
    </section>
  );
}
