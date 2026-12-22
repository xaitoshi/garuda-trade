import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BattleArena } from "../../components/BattleArena";
import { CombatTicker } from "../../components/CombatTicker";
import { HealthBars } from "../../components/HealthBars";
import { PriceChart } from "../../components/PriceChart";
import { BrandHeader, Screen } from "../../components/Screen";
import { Btn, Card, Field, Mute, Pill, Segmented } from "../../components/ui";
import { usePoll } from "../../hooks/usePoll";
import { api } from "../../lib/api";
import { dailyLockedOf } from "../../lib/battle";
import { POLL, TIMEFRAMES, type Timeframe } from "../../lib/config";
import { fallbackCandles } from "../../lib/fallbackCandles";
import { closedText, pctSigned, px, usd, usdSigned } from "../../lib/format";
import { tapError, tapMedium, tapSuccess } from "../../lib/haptics";
import { changePct } from "../../lib/markets";
import { useSession } from "../../lib/session";
import { colors, fonts } from "../../lib/theme";
import { SIZE_PRESETS, clampLeverage, estimateLiq, marginFor, sizeForPct } from "../../lib/tradeMath";

export default function TradeScreen() {
  const session = useSession();
  const { account, symbol, setSymbol, demoMode, signedIn, placeOrder, closePosition, cancelOrder, markPrices } = session;
  const [tf, setTf] = useState<Timeframe>("1h");
  const [chartMode, setChartMode] = useState<"candles" | "spark">("candles");
  const [sideTab, setSideTab] = useState<"long" | "short">("long");
  const [preset, setPreset] = useState<(typeof SIZE_PRESETS)[number]>(0.25);
  const [leverage, setLeverage] = useState(5);
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [bookTab, setBookTab] = useState<"positions" | "orders">("positions");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const market = usePoll(() => api.market(symbol), POLL.marketMs, symbol);
  const candles = usePoll(() => api.candles(symbol, tf, 80), POLL.chartMs, `${symbol}:${tf}`);
  const liveCandles = candles.data?.candles ?? [];
  const chartCandles = liveCandles.length ? liveCandles : fallbackCandles(symbol);
  const mark = market.data?.mark ?? chartCandles[chartCandles.length - 1]?.close;
  const maxLev = market.data?.maxLeverage ?? 10;
  const lev = clampLeverage(leverage, maxLev);
  const change = chartCandles.length && mark !== undefined ? changePct(chartCandles, mark, tf === "1d" ? 1 : tf === "4h" ? 6 : tf === "1h" ? 24 : 96) : undefined;
  const locked = dailyLockedOf(account);

  useEffect(() => {
    if (mark !== undefined) markPrices({ [symbol]: mark });
  }, [mark, symbol, markPrices]);

  const equity = account?.account.equity ?? 0;
  const size = mark ? sizeForPct(preset, equity, lev, mark, symbol) : 0;
  const notional = mark ? size * mark : 0;
  const margin = marginFor(notional, maxLev);
  const liq = mark ? estimateLiq(sideTab, mark, lev) : undefined;
  const canTrade = Boolean(account) && (demoMode || signedIn);
  const readOnly = !canTrade;

  const submit = async () => {
    if (!mark || readOnly || locked) return;
    setBusy(true);
    setNotice(null);
    try {
      void tapMedium();
      const res = await placeOrder(
        {
          symbol,
          side: sideTab === "long" ? "buy" : "sell",
          size,
          type: "market",
          stopLoss: sl ? Number(sl) : undefined,
          takeProfit: tp ? Number(tp) : undefined,
        },
        mark,
      );
      if (!res.accepted) {
        void tapError();
        setNotice(res.reason ?? "Order rejected");
      } else {
        void tapSuccess();
        setNotice(`${sideTab === "long" ? "Long" : "Short"} ${symbol} filled`);
      }
    } catch (e) {
      void tapError();
      setNotice(e instanceof Error ? e.message : "Order failed");
    } finally {
      setBusy(false);
    }
  };

  const positions = account?.positions ?? [];
  const orders = account?.openOrders ?? [];
  const symbols = useMemo(() => ["BTC", "ETH", "SOL", "H100", "OPENAI", "EURUSD", "GOLD", symbol].filter((s, i, a) => a.indexOf(s) === i), [symbol]);

  return (
    <Screen>
      <BrandHeader kicker={demoMode ? "DEMO DESK" : signedIn ? "LIVE SESSION" : "READ ONLY"} title="TRADE" />
      {account ? <BattleArena account={account} symbol={symbol} compact /> : null}
      {account ? <HealthBars account={account} /> : null}
      <CombatTicker account={account} />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {symbols.map((s) => (
          <Pill key={s} label={s} on={s === symbol} onPress={() => setSymbol(s)} />
        ))}
      </ScrollView>
      <View style={styles.head}>
        <View>
          <Text style={styles.sym}>{symbol}</Text>
          <Mute>{market.data?.display ?? `${symbol}-PERP`}</Mute>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={styles.mark}>{mark !== undefined ? px(mark, symbol) : "—"}</Text>
          <Text style={{ color: (change ?? 0) >= 0 ? colors.profit : colors.loss, fontWeight: "700" }}>
            {change === undefined ? "—" : pctSigned(change)}
          </Text>
        </View>
      </View>
      {market.data && !market.data.tradable ? <Mute>{closedText(market.data.tradableReason)}</Mute> : null}

      <Card style={{ padding: 10, gap: 10, backgroundColor: "#000" }}>
        <View style={styles.tfRow}>
          {TIMEFRAMES.map((t) => (
            <Pill key={t} label={t} on={tf === t} onPress={() => setTf(t)} />
          ))}
          <Pill label={chartMode === "candles" ? "Candles" : "Spark"} on onPress={() => setChartMode((m) => (m === "candles" ? "spark" : "candles"))} />
        </View>
        <PriceChart candles={chartCandles} mode={chartMode} mark={mark} symbol={symbol} loading={candles.loading && !liveCandles.length} />
        {!liveCandles.length ? <Mute>Showing preview candles until the live book answers.</Mute> : null}
      </Card>

      <Card style={{ gap: 12 }}>
        <Segmented
          options={[
            { id: "long", label: "Long" },
            { id: "short", label: "Short" },
          ]}
          value={sideTab}
          onChange={(id) => setSideTab(id as "long" | "short")}
        />
        <Mute>Size presets · {account ? `${usd(equity, 0)} equity` : "No account"}</Mute>
        <View style={styles.tfRow}>
          {SIZE_PRESETS.map((p) => (
            <Pill key={p} label={`${Math.round(p * 100)}%`} on={preset === p} onPress={() => setPreset(p)} />
          ))}
        </View>
        <Mute>Leverage {lev}x / {maxLev}x max</Mute>
        <View style={styles.levRow}>
          <Pressable style={styles.levBtn} onPress={() => setLeverage((n) => clampLeverage(n - 1, maxLev))}>
            <Text style={styles.levBtnText}>−</Text>
          </Pressable>
          <View style={styles.levTrack}>
            <View style={[styles.levFill, { width: `${(lev / maxLev) * 100}%` }]} />
          </View>
          <Pressable style={styles.levBtn} onPress={() => setLeverage((n) => clampLeverage(n + 1, maxLev))}>
            <Text style={styles.levBtnText}>+</Text>
          </Pressable>
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Mute>Stop loss</Mute>
            <Field value={sl} onChangeText={setSl} placeholder="Optional" keyboardType="decimal-pad" />
          </View>
          <View style={{ flex: 1 }}>
            <Mute>Take profit</Mute>
            <Field value={tp} onChangeText={setTp} placeholder="Optional" keyboardType="decimal-pad" />
          </View>
        </View>
        <Mute>
          Size {size || "—"} · Notional {usd(notional, 0)} · Margin {usd(margin, 0)} · Est. liq {liq ? px(liq, symbol) : "—"}
        </Mute>
        {locked ? (
          <Mute>Daily loss limit hit. New opens pause until 00:00 UTC. Reduce-only closes still work.</Mute>
        ) : null}
        {readOnly ? (
          <Mute>Sign in from Profile, or turn Demo Mode on, to send orders. Live checkout stays on garuda.markets.</Mute>
        ) : (
          <Btn
            label={busy ? "Sending…" : locked ? "Daily loss locked" : sideTab === "long" ? `Long ${symbol}` : `Short ${symbol}`}
            tone={sideTab === "long" ? "profit" : "loss"}
            disabled={busy || locked || !mark || size <= 0 || market.data?.tradable === false}
            onPress={() => void submit()}
          />
        )}
        {notice ? <Mute>{notice}</Mute> : null}
      </Card>

      <Segmented
        options={[
          { id: "positions", label: "Positions" },
          { id: "orders", label: "Orders" },
        ]}
        value={bookTab}
        onChange={(id) => setBookTab(id as "positions" | "orders")}
      />
      {bookTab === "positions" ? (
        positions.length === 0 ? (
          <Mute>No open positions.</Mute>
        ) : (
          positions.map((p) => (
            <Card key={p.symbol} style={{ gap: 8 }}>
              <View style={styles.head}>
                <Text style={styles.sym}>{p.symbol} {p.side}</Text>
                <Text style={{ color: p.unrealizedPnl >= 0 ? colors.profit : colors.loss, fontFamily: fonts.pixel, fontSize: 18 }}>{usdSigned(p.unrealizedPnl, 2)}</Text>
              </View>
              <Mute>
                {p.size} @ {px(p.entryPrice, p.symbol)} · mark {px(p.markPrice, p.symbol)}
              </Mute>
              <Btn
                label="Close"
                tone="ember"
                onPress={() => {
                  void tapMedium();
                  void closePosition(p.symbol, p.markPrice).then((r) => setNotice(r.accepted ? `Closed ${p.symbol}` : r.reason ?? "Close failed"));
                }}
              />
            </Card>
          ))
        )
      ) : orders.length === 0 ? (
        <Mute>No open orders.</Mute>
      ) : (
        orders.map((o) => (
          <Card key={o.id} style={{ gap: 8 }}>
            <Text style={styles.sym}>{o.symbol} {o.side} {o.type}</Text>
            <Mute>
              {o.remaining} remaining {o.limitPrice ? `@ ${px(o.limitPrice, o.symbol)}` : ""}
            </Mute>
            {!demoMode && signedIn ? <Btn label="Cancel" onPress={() => void cancelOrder(o.id)} /> : null}
          </Card>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  sym: { color: colors.bone, fontSize: 22, fontFamily: fonts.pixel, letterSpacing: -0.4 },
  mark: { color: colors.bone, fontSize: 26, fontFamily: fonts.pixel, letterSpacing: -0.6 },
  tfRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  levRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  levTrack: { flex: 1, height: 10, borderRadius: 99, backgroundColor: colors.cardAlt, overflow: "hidden" },
  levFill: { height: 10, backgroundColor: colors.ember },
  levBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.cardAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  levBtnText: { color: colors.bone, fontSize: 22, fontFamily: fonts.pixel },
});
