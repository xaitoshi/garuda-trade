import { useEffect, useMemo, useState } from "react";
import { api, mapPool } from "../lib/api";
import { POLL } from "../lib/config";
import { FALLBACK_MARKETS, changePct, mergeMarketList, withFallbackMarks } from "../lib/markets";
import type { MarketListItem, Rules } from "../lib/types";
import { useSession } from "../lib/session";

export function useMarketBoard() {
  const { rules, markPrices } = useSession();
  const [rows, setRows] = useState<MarketListItem[]>(() => withFallbackMarks(FALLBACK_MARKETS));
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
          return withFallbackMarks(merged.map((m) => ({ ...m, mark: prevBy.get(m.symbol)?.mark, change24h: prevBy.get(m.symbol)?.change24h })));
        });
        setSource("live");
        setError(null);
      } catch (e) {
        if (!alive) return;
        setRows((prev) => (prev.length ? prev : withFallbackMarks(FALLBACK_MARKETS)));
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
      const marks: Record<string, number> = {};
      await mapPool(symbols, 6, async (symbol) => {
        try {
          const snap = await api.market(symbol);
          if (!alive || !snap) return null;
          marks[symbol] = snap.mark;
          setRows((prev) =>
            prev.map((row) =>
              row.symbol === symbol
                ? { ...row, mark: snap.mark, tradable: snap.tradable, class: snap.class || row.class, maxLeverage: snap.maxLeverage || row.maxLeverage, display: snap.display }
                : row,
            ),
          );
          return snap;
        } catch {
          return null;
        }
      });
      if (alive && Object.keys(marks).length) markPrices(marks);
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
      await mapPool(symbols, 4, async (symbol) => {
        try {
          const c = await api.candles(symbol, "1h", 25);
          const mark = c.candles[c.candles.length - 1]?.close;
          const change24h = mark !== undefined ? changePct(c.candles, mark, 24) : undefined;
          if (!alive || change24h === undefined) return;
          setRows((prev) => prev.map((row) => (row.symbol === symbol ? { ...row, change24h } : row)));
        } catch {
          /* keep last */
        }
      });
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
