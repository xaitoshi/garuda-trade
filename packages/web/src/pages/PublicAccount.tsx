import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../lib/api";
import { KnightImg } from "../components/Art";
import { artLevel, publicTierLabel } from "../lib/ceremony";

type View = {
  knight?: string;
  tier?: string;
  level?: number | null;
  size?: number;
  returnPct?: number;
  wallet?: string;
  phoenixFills?: { symbol: string; side?: string; size: number; price?: number; signature: string; ts: number }[];
  fillsNote?: string;
};

export function PublicAccount() {
  const { id = "" } = useParams();
  const [row, setRow] = useState<View | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.publicAccount(id).then((d) => setRow(d as View)).catch((e) => setErr(e instanceof Error ? e.message : "Not public"));
  }, [id]);
  return (
    <main className="pg-public" data-testid="public-account">
      {err && <p className="empty-note">{err}</p>}
      {row && (
        <>
          <KnightImg level={artLevel(row.tier ?? "squire")} state="victory" size={160} alt="" />
          <h1 className="pt">{row.knight}</h1>
          <p>{publicTierLabel(row.tier ?? "squire", row.level)} · ${row.size} · {row.returnPct}%</p>
          {row.wallet && <p className="mute">{row.wallet.slice(0, 4)}…{row.wallet.slice(-4)}</p>}
          <h2>Phoenix fills</h2>
          {(row.phoenixFills ?? []).length === 0 && <p className="empty-note">{row.fillsNote ?? "No live Phoenix fills."}</p>}
          <ul>
            {(row.phoenixFills ?? []).map((f) => (
              <li key={f.signature}>{f.side} {f.size} {f.symbol} @ {f.price} · <a href={`https://explorer.solana.com/tx/${f.signature}?cluster=devnet`}>{f.signature.slice(0, 8)}</a></li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
