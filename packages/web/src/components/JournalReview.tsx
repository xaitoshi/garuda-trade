import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { errorText } from "../lib/api";
import { usd, usdSigned } from "../lib/format";
import { SETUP_TAGS, flagLabel, journal, shareHref, type JournalEntry, type JournalList } from "../lib/journal";

export function JournalReview() {
  const [data, setData] = useState<JournalList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [symbol, setSymbol] = useState("");
  const [tag, setTag] = useState("");
  const [flag, setFlag] = useState("");
  const [result, setResult] = useState<"" | "win" | "loss">("");
  const [day, setDay] = useState<string | null>(null);
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));

  const load = () =>
    journal
      .list()
      .then((r) => {
        setData(r);
        setErr(null);
        const last = r.byDay[r.byDay.length - 1]?.day;
        if (last) setMonth(last.slice(0, 7));
      })
      .catch((e) => setErr(errorText(e)));

  useEffect(() => {
    void load();
  }, []);

  const symbols = useMemo(() => [...new Set((data?.entries ?? []).map((e) => e.symbol))].sort(), [data]);
  const feed = useMemo(() => {
    return (data?.entries ?? []).filter((e) => {
      if (symbol && e.symbol !== symbol) return false;
      if (tag && !e.setupTags.includes(tag)) return false;
      if (flag && !e.autoFlags.includes(flag)) return false;
      if (result === "win" && !(e.realizedPnl > 0)) return false;
      if (result === "loss" && !(e.realizedPnl < 0)) return false;
      if (day && new Date(e.closedAt).toISOString().slice(0, 10) !== day) return false;
      return true;
    });
  }, [data, symbol, tag, flag, result, day]);

  if (err) return <div className="so-empty">{err}</div>;
  if (!data) return <div className="so-empty">Loading journal…</div>;
  const s = data.summary;
  return (
    <div className="jnl-review" data-testid="journal-review">
      <div className="jnl-kpis" data-testid="journal-kpis">
        <Kpi label="Total logged" value={String(s.totalLogged)} />
        <Kpi label="Win rate" value={s.winRate == null ? "—" : `${Math.round(s.winRate * 100)}%`} />
        <Kpi label="Avg win / avg loss" value={`${s.avgWin == null ? "—" : usd(s.avgWin, 2)} / ${s.avgLoss == null ? "—" : usd(s.avgLoss, 2)}`} />
        <Kpi label="Profit factor" value={s.profitFactor == null ? "—" : s.profitFactor.toFixed(2)} />
        <Kpi label="Most costly leak" value={s.mostCostlyLeak ? `${flagLabel(s.mostCostlyLeak.flag)} ${usdSigned(s.mostCostlyLeak.netPnl, 2)}` : "—"} />
      </div>
      <CalendarHeatmap month={month} days={data.byDay} selected={day} onMonth={setMonth} onPick={(d) => setDay(day === d ? null : d)} />
      <Breakdown title="Setup tags" rows={data.byTag} label={(k) => k} />
      <Breakdown title="Prop-firm leaks" rows={data.byFlag} label={flagLabel} />
      <div className="jnl-filters" data-testid="journal-filters">
        <select value={symbol} onChange={(e) => setSymbol(e.target.value)} aria-label="Filter by symbol">
          <option value="">All symbols</option>
          {symbols.map((sbl) => (
            <option key={sbl}>{sbl}</option>
          ))}
        </select>
        <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Filter by setup tag">
          <option value="">All setups</option>
          {SETUP_TAGS.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select value={flag} onChange={(e) => setFlag(e.target.value)} aria-label="Filter by leak flag">
          <option value="">All flags</option>
          <option value="no_sl">No SL</option>
          <option value="revenge_10m">Revenge</option>
          <option value="sized_up_after_loss">Sized up</option>
        </select>
        <select value={result} onChange={(e) => setResult(e.target.value as "" | "win" | "loss")} aria-label="Filter by win or loss">
          <option value="">Wins and losses</option>
          <option value="win">Wins</option>
          <option value="loss">Losses</option>
        </select>
        {day && (
          <button type="button" className="so-link" onClick={() => setDay(null)}>
            Clear {day}
          </button>
        )}
      </div>
      <div className="jnl-feed" data-testid="journal-feed">
        {feed.length === 0 && <div className="so-empty">No journal entries match these filters.</div>}
        {feed.map((e) => (
          <ReviewCard key={`${e.challengeId}:${e.tradeRef}`} entry={e} onSaved={() => void load()} />
        ))}
      </div>
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="jnl-kpi">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function CalendarHeatmap({
  month,
  days,
  selected,
  onMonth,
  onPick,
}: {
  month: string;
  days: { day: string; netPnl: number; trades: number }[];
  selected: string | null;
  onMonth: (m: string) => void;
  onPick: (d: string) => void;
}) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y!, (m ?? 1) - 1, 1));
  const startPad = first.getUTCDay();
  const count = new Date(Date.UTC(y!, m ?? 1, 0)).getUTCDate();
  const by = new Map(days.map((d) => [d.day, d]));
  const max = Math.max(1, ...days.filter((d) => d.day.startsWith(month)).map((d) => Math.abs(d.netPnl)));
  const shift = (delta: number) => {
    const dt = new Date(Date.UTC(y!, (m ?? 1) - 1 + delta, 1));
    onMonth(dt.toISOString().slice(0, 7));
  };
  return (
    <section className="jnl-cal" data-testid="journal-calendar">
      <div className="jnl-cal-hd">
        <button type="button" onClick={() => shift(-1)} aria-label="Previous month">
          ‹
        </button>
        <b>{first.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}</b>
        <button type="button" onClick={() => shift(1)} aria-label="Next month">
          ›
        </button>
      </div>
      <div className="jnl-cal-grid">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <span key={`${d}${i}`} className="jnl-cal-dow">
            {d}
          </span>
        ))}
        {Array.from({ length: startPad }).map((_, i) => (
          <span key={`p${i}`} />
        ))}
        {Array.from({ length: count }).map((_, i) => {
          const day = `${month}-${String(i + 1).padStart(2, "0")}`;
          const hit = by.get(day);
          const intensity = hit ? Math.min(1, Math.abs(hit.netPnl) / max) : 0;
          const bg = !hit ? "transparent" : hit.netPnl >= 0 ? `rgba(74,222,128,${0.18 + intensity * 0.7})` : `rgba(248,113,113,${0.18 + intensity * 0.7})`;
          return (
            <button key={day} type="button" className={`jnl-cal-cell${selected === day ? " on" : ""}`} style={{ background: bg }} onClick={() => onPick(day)} title={hit ? `${day} ${usdSigned(hit.netPnl, 2)}` : day}>
              {i + 1}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Breakdown({ title, rows, label }: { title: string; rows: { key: string; trades: number; winRate: number | null; netPnl: number }[]; label: (k: string) => string }) {
  return (
    <section className="jnl-break" data-testid={title === "Setup tags" ? "journal-setups" : "journal-leaks"}>
      <h3>{title}</h3>
      {rows.length === 0 && <div className="so-mute">None yet.</div>}
      {rows.map((r) => (
        <div className="jnl-break-row" key={r.key}>
          <span>{label(r.key)}</span>
          <span>{r.trades} trades</span>
          <span>{r.winRate == null ? "—" : `${Math.round(r.winRate * 100)}%`}</span>
          <b className={r.netPnl >= 0 ? "so-up" : "so-down"}>{usdSigned(r.netPnl, 2)}</b>
        </div>
      ))}
    </section>
  );
}

function ReviewCard({ entry, onSaved }: { entry: JournalEntry; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState(entry.setupTags);
  const [thesis, setThesis] = useState(entry.thesis ?? "");
  const [note, setNote] = useState(entry.note ?? "");
  const save = async () => {
    await journal.save(entry.tradeRef, { challengeId: entry.challengeId, setup_tags: tags, thesis: thesis || null, note: note || null });
    onSaved();
    setOpen(false);
  };
  return (
    <article className="jnl-card" data-testid="journal-card">
      <div className="jnl-card-hd">
        <b>
          {entry.symbol} {entry.side === "long" ? "Long" : "Short"}
        </b>
        <span className={entry.realizedPnl >= 0 ? "so-up" : "so-down"}>{usdSigned(entry.realizedPnl, 2)}</span>
      </div>
      <div className="jnl-pills">
        {entry.autoFlags.map((f) => (
          <i key={f} className="jnl-flag">
            {flagLabel(f)}
          </i>
        ))}
        {entry.setupTags.map((t) => (
          <i key={t} className="jnl-pill on">
            {t}
          </i>
        ))}
      </div>
      {(entry.thesis || entry.note) && <p className="jnl-card-note">{entry.thesis || entry.note}</p>}
      <div className="jnl-card-acts">
        <button type="button" className="so-link" onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "Edit"}
        </button>
        <Link className="so-btn so-btn-ghost" to={shareHref(entry)} data-testid="journal-share">
          Share to /social
        </Link>
      </div>
      {open && (
        <div className="jnl-edit">
          <div className="jnl-pills">
            {SETUP_TAGS.map((tag) => (
              <button key={tag} type="button" className={`jnl-pill${tags.includes(tag) ? " on" : ""}`} onClick={() => setTags(tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag])}>
                {tag}
              </button>
            ))}
          </div>
          <input value={thesis} onChange={(e) => setThesis(e.target.value)} placeholder="Thesis" maxLength={280} />
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note" maxLength={2000} rows={2} />
          <button type="button" className="so-btn so-btn-light" onClick={() => void save()}>
            Save
          </button>
        </div>
      )}
    </article>
  );
}
