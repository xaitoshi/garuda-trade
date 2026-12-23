import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText } from "../lib/api";
import { CARD_SIZE, cardModel, statsFileName, type AdminStats, type Range, type Ratio } from "../lib/adminStats";
import { renderStatsCard } from "../lib/statsCard";

const seg = (on: boolean) => (on ? "btn btn-fire btn-sm" : "btn btn-ghost btn-sm");

/** The screenshot-ready stats card. Counts and dollar totals only; the PNG is the canvas as shown. Admin only. */
export function AdminShareStats({ token }: { token: string }) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ratio, setRatio] = useState<Ratio>("16:9");
  const [range, setRange] = useState<Range>(7);
  const [busy, setBusy] = useState(false);
  const cv = useRef<HTMLCanvasElement>(null);
  const paint = useRef(0);

  const load = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      setStats((await api.admin(token, "/admin/stats")) as unknown as AdminStats);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const model = useMemo(() => (stats ? cardModel(stats, ratio, range) : null), [stats, ratio, range]);

  useEffect(() => {
    if (!model || !cv.current) return;
    const mine = ++paint.current;
    void renderStatsCard(cv.current, model).catch((e) => {
      if (mine === paint.current) setErr(errorText(e));
    });
  }, [model]);

  const download = () => {
    const c = cv.current;
    if (!c || !stats) return;
    c.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = statsFileName(stats.generatedAt, ratio);
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  };

  const { w, h } = CARD_SIZE[ratio];
  return (
    <section className="panel" data-testid="admin-share-stats" style={{ padding: 16, margin: "12px 0 20px" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <b style={{ marginRight: "auto" }}>Share stats</b>
        <span className="mute">Size</span>
        <button type="button" className={seg(ratio === "16:9")} aria-pressed={ratio === "16:9"} data-testid="stats-ratio-16x9" onClick={() => setRatio("16:9")}>16:9</button>
        <button type="button" className={seg(ratio === "1:1")} aria-pressed={ratio === "1:1"} data-testid="stats-ratio-1x1" onClick={() => setRatio("1:1")}>1:1</button>
        <span className="mute" style={{ marginLeft: 8 }}>Chart</span>
        <button type="button" className={seg(range === 7)} aria-pressed={range === 7} data-testid="stats-range-7" onClick={() => setRange(7)}>7d</button>
        <button type="button" className={seg(range === 30)} aria-pressed={range === 30} data-testid="stats-range-30" onClick={() => setRange(30)}>30d</button>
        <button type="button" className="btn btn-ghost btn-sm" data-testid="stats-refresh" disabled={busy} onClick={() => void load()} style={{ marginLeft: 8 }}>{busy ? "Loading…" : "Refresh"}</button>
        <button type="button" className="btn btn-fire btn-sm" data-testid="stats-download" disabled={!stats} onClick={download}>Download PNG</button>
      </div>
      {err && <p className="dn" data-testid="stats-error">{err}</p>}
      {!stats && !err && <p className="mute">Loading stats…</p>}
      <canvas
        ref={cv}
        data-testid="stats-canvas"
        aria-label="Garuda stats card"
        style={{ display: stats ? "block" : "none", width: "100%", maxWidth: ratio === "16:9" ? 1000 : 640, aspectRatio: `${w} / ${h}`, borderRadius: 12 }}
      />
      <p className="mute" style={{ marginTop: 10, marginBottom: 0 }}>
        Simulated (paper) notional, not onchain volume. Counts only: no wallets, emails or payouts on the card. Wallets counted are sign-ins. Visitor traffic is in the Traffic section below.
      </p>
    </section>
  );
}
