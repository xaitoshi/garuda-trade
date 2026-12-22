import { useEffect, useMemo, useState } from "react";
import { api, mapPool } from "../lib/api";
import { POLL } from "../lib/config";
import { FALLBACK_MARKETS, changePct, mergeMarketList } from "../lib/markets";
import type { MarketListItem, Rules } from "../lib/types";
import { useSession } from "../lib/session";

export function useMarketBoard() {
  const { rules, markPrices } = useSession();
  const [rows, setRows] = useState<MarketListItem[]>(FALLBACK_MARKETS);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<"live" | "fallback">("fallback");
  const symbolKey = rows.map((r) => r.symbol).join(",");

  useEffect(() => {
    let alive = true;
    const loadList = async (r?: Rules) => {
      try {
        const listed = await api.v1Markets();
        if (!alive) return;
        setRows((prev) => {
          const merged = mergeMarketList(listed.markets, r?.markets);
          const prevBy = new Map(prev.map((m) => [m.symbol, m]));
          return merged.map((m) => ({ ...m, mark: prevBy.get(m.symbol)?.mark, change24h: prevBy.get(m.symbol)?.change24h }));
        });
        setSource("live");
        setError(null);
      } catch (e) {
        if (!alive) return;
        setRows((prev) => (prev.length ? prev : FALLBACK_MARKETS));
        setSource("fallback");
        setError(e instanceof Error ? e.message : "Markets unavailable");
      }
    };
    void loadList(rules);
    const id = setInterval(() => void loadList(rules), 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [rules]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const symbols = symbolKey.split(",").filter(Boolean);
      if (!symbols.length) return;
      const snaps = await mapPool(symbols, 6, async (symbol) => {
        try {
          return await api.market(symbol);
        } catch {
          return null;
        }
      });
      if (!alive) return;
      const marks: Record<string, number> = {};
      setRows((prev) =>
        prev.map((row) => {
          const snap = snaps.find((s) => s?.symbol === row.symbol);
          if (!snap) return row;
          marks[row.symbol] = snap.mark;
          return { ...row, mark: snap.mark, tradable: snap.tradable, class: snap.class || row.class, maxLeverage: snap.maxLeverage || row.maxLeverage, display: snap.display };
        }),
      );
      if (Object.keys(marks).length) markPrices(marks);
    };
    void tick();
    const id = setInterval(() => void tick(), POLL.marketsMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [symbolKey, markPrices]);

  useEffect(() => {
    let alive = true;
    const loadChanges = async () => {
      const symbols = symbolKey.split(",").filter(Boolean);
      const changes = await mapPool(symbols, 4, async (symbol) => {
        try {
          const c = await api.candles(symbol, "1h", 25);
          const mark = c.candles[c.candles.length - 1]?.close;
          return { symbol, change24h: mark !== undefined ? changePct(c.candles, mark, 24) : undefined };
        } catch {
          return { symbol, change24h: undefined };
        }
      });
      if (!alive) return;
      setRows((prev) =>
        prev.map((row) => {
          const hit = changes.find((c) => c.symbol === row.symbol);
          return hit?.change24h === undefined ? row : { ...row, change24h: hit.change24h };
        }),
      );
    };
    void loadChanges();
    const id = setInterval(() => void loadChanges(), 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [symbolKey]);

  const bySymbol = useMemo(() => new Map(rows.map((r) => [r.symbol, r])), [rows]);
  return { rows, bySymbol, error, source };
}
