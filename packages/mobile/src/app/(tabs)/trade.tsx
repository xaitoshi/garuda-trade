import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { PriceChart } from "../../components/PriceChart";
import { Screen } from "../../components/Screen";
import { Btn, Card, Field, Label, Mute, Pill } from "../../components/ui";
import { api } from "../../lib/api";
import { POLL, TIMEFRAMES, type Timeframe } from "../../lib/config";
import { closedText, pctSigned, px, usd, usdSigned } from "../../lib/format";
import { tapError, tapMedium, tapSuccess } from "../../lib/haptics";
import { changePct } from "../../lib/markets";
import { useSession } from "../../lib/session";
import { colors, fonts } from "../../lib/theme";
import { SIZE_PRESETS, clampLeverage, estimateLiq, marginFor, sizeForPct } from "../../lib/tradeMath";
import { usePoll } from "../../hooks/usePoll";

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
  const mark = market.data?.mark;
  const maxLev = market.data?.maxLeverage ?? 10;
  const lev = clampLeverage(leverage, maxLev);
  const change = candles.data && mark !== undefined ? changePct(candles.data.candles, mark, tf === "1d" ? 1 : tf === "4h" ? 6 : tf === "1h" ? 24 : 96) : undefined;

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
    if (!mark || readOnly) return;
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
      <Label>Trade {demoMode ? "· Demo" : signedIn ? "· Live session" : "· Read only"}</Label>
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

      <Card style={{ padding: 10, gap: 10 }}>
        <View style={styles.tfRow}>
          {TIMEFRAMES.map((t) => (
            <Pill key={t} label={t} on={tf === t} onPress={() => setTf(t)} />
          ))}
          <Pill label={chartMode === "candles" ? "Candles" : "Spark"} on onPress={() => setChartMode((m) => (m === "candles" ? "spark" : "candles"))} />
        </View>
        <PriceChart candles={candles.data?.candles ?? []} mode={chartMode} />
      </Card>

      <Card style={{ gap: 12 }}>
        <View style={styles.tfRow}>
          <Pressable style={[styles.side, sideTab === "long" ? { backgroundColor: colors.profit } : null]} onPress={() => setSideTab("long")}>
            <Text style={[styles.sideText, sideTab === "long" ? { color: colors.bgDeep } : null]}>Long</Text>
          </Pressable>
          <Pressable style={[styles.side, sideTab === "short" ? { backgroundColor: colors.loss } : null]} onPress={() => setSideTab("short")}>
            <Text style={[styles.sideText, sideTab === "short" ? { color: colors.bgDeep } : null]}>Short</Text>
          </Pressable>
        </View>
        <Mute>Size presets · {account ? `${usd(equity, 0)} equity` : "No account"}</Mute>
        <View style={styles.tfRow}>
          {SIZE_PRESETS.map((p) => (
            <Pill key={p} label={`${Math.round(p * 100)}%`} on={preset === p} onPress={() => setPreset(p)} />
          ))}
        </View>
        <Mute>Leverage {lev}x / {maxLev}x max</Mute>
        <View style={styles.levRow}>
          <Btn label="−" onPress={() => setLeverage((n) => clampLeverage(n - 1, maxLev))} />
          <View style={styles.levTrack}>
            <View style={[styles.levFill, { width: `${(lev / maxLev) * 100}%` }]} />
          </View>
          <Btn label="+" onPress={() => setLeverage((n) => clampLeverage(n + 1, maxLev))} />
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
        {readOnly ? (
          <Mute>Sign in from Profile, or turn Demo Mode on, to send orders. Live checkout stays on garuda.markets.</Mute>
        ) : (
          <Btn
            label={busy ? "Sending…" : sideTab === "long" ? `Long ${symbol}` : `Short ${symbol}`}
            tone={sideTab === "long" ? "profit" : "loss"}
            disabled={busy || !mark || size <= 0 || market.data?.tradable === false}
            onPress={() => void submit()}
          />
        )}
        {notice ? <Mute>{notice}</Mute> : null}
      </Card>

      <View style={styles.tfRow}>
        <Pill label="Open positions" on={bookTab === "positions"} onPress={() => setBookTab("positions")} />
        <Pill label="Open orders" on={bookTab === "orders"} onPress={() => setBookTab("orders")} />
      </View>
      {bookTab === "positions" ? (
        positions.length === 0 ? (
          <Mute>No open positions.</Mute>
        ) : (
          positions.map((p) => (
            <Card key={p.symbol} style={{ gap: 8 }}>
              <View style={styles.head}>
                <Text style={styles.sym}>{p.symbol} {p.side}</Text>
                <Text style={{ color: p.unrealizedPnl >= 0 ? colors.profit : colors.loss, fontWeight: "700" }}>{usdSigned(p.unrealizedPnl, 2)}</Text>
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
  sym: { color: colors.bone, fontSize: 22, fontWeight: "700", fontFamily: fonts.pixel },
  mark: { color: colors.bone, fontSize: 22, fontWeight: "700" },
  tfRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  side: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.cardAlt,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  sideText: { color: colors.bone, fontWeight: "800", fontSize: 16 },
  levRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  levTrack: { flex: 1, height: 10, borderRadius: 99, backgroundColor: colors.cardAlt, overflow: "hidden" },
  levFill: { height: 10, backgroundColor: colors.ember },
});
