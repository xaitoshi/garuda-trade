import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BattleArena } from "../../components/BattleArena";
import { CombatTicker } from "../../components/CombatTicker";
import { DottedSlider } from "../../components/DottedSlider";
import { HealthBars } from "../../components/HealthBars";
import { PriceChart } from "../../components/PriceChart";
import { BrandHeader, Screen } from "../../components/Screen";
import { Btn, Card, Field, Mute, OrderTabs, Pill, SideToggle } from "../../components/ui";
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
import { clampLeverage, estimateLiq, marginFor, sizeForPct } from "../../lib/tradeMath";

type OrderType = "market" | "limit" | "stop";

export default function TradeScreen() {
  const session = useSession();
  const { account, symbol, setSymbol, demoMode, signedIn, placeOrder, closePosition, cancelOrder, markPrices } = session;
  const [tf, setTf] = useState<Timeframe>("1h");
  const [sideTab, setSideTab] = useState<"long" | "short">("long");
  const [orderType, setOrderType] = useState<OrderType>("market");
  const [sizePct, setSizePct] = useState(25);
  const [leverage, setLeverage] = useState(5);
  const [levOpen, setLevOpen] = useState(false);
  const [levLocked, setLevLocked] = useState(false);
  const [limitPx, setLimitPx] = useState("");
  const [triggerPx, setTriggerPx] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [tpOn, setTpOn] = useState(false);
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

  useEffect(() => {
    setLevLocked(false);
    setLevOpen(false);
  }, [symbol]);

  const equity = account?.account.equity ?? 0;
  const size = mark ? sizeForPct(sizePct / 100, equity, lev, mark, symbol) : 0;
  const notional = mark ? size * mark : 0;
  const margin = marginFor(notional, lev);
  const liq = mark ? estimateLiq(sideTab, mark, lev) : undefined;
  const canTrade = Boolean(account) && (demoMode || signedIn);
  const readOnly = !canTrade;
  const sideLabel = sideTab === "long" ? "Buy / Long" : "Sell / Short";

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
          type: orderType,
          limitPrice: orderType === "limit" && limitPx ? Number(limitPx) : undefined,
          stopLoss: tpOn && sl ? Number(sl) : undefined,
          takeProfit: tpOn && tp ? Number(tp) : undefined,
        },
        mark,
      );
      if (!res.accepted) {
        void tapError();
        setNotice(res.reason ?? "Order rejected");
      } else {
        void tapSuccess();
        setNotice(`${sideLabel} ${symbol} filled`);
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
          <Text style={{ color: (change ?? 0) >= 0 ? colors.profit : colors.loss, fontFamily: fonts.sans, fontSize: 12 }}>
            {change === undefined ? "—" : pctSigned(change)}
          </Text>
        </View>
      </View>
      {market.data && !market.data.tradable ? <Mute>{closedText(market.data.tradableReason)}</Mute> : null}

      <Card style={{ padding: 10, gap: 10 }}>
        <View style={styles.tfRow}>
          {TIMEFRAMES.map((t) => (
            <Pressable key={t} onPress={() => setTf(t)} style={styles.tf}>
              <Text style={[styles.tfText, tf === t ? styles.tfOn : null]}>{t}</Text>
              {tf === t ? <View style={styles.tfDots}><View style={styles.tfDot} /><View style={styles.tfDot} /><View style={styles.tfDot} /></View> : null}
            </Pressable>
          ))}
        </View>
        <PriceChart candles={chartCandles} mode="candles" mark={mark} symbol={symbol} loading={candles.loading && !liveCandles.length} />
        {!liveCandles.length ? <Mute>Showing preview candles until the live book answers.</Mute> : null}
      </Card>

      <Card style={{ gap: 14 }}>
        <SideToggle side={sideTab} onChange={setSideTab} />
        <OrderTabs value={orderType} onChange={(id) => setOrderType(id as OrderType)} />

        <View style={styles.tkRow}>
          <Text style={styles.tkLabel}>Cross margin</Text>
          <Pressable
            style={[styles.levBtn, levLocked ? styles.levLocked : null]}
            onPress={() => setLevOpen((o) => !o)}
          >
            <Text style={styles.levBtnText}>{lev}×</Text>
            {levLocked ? <Text style={styles.lockIc}>▣</Text> : null}
          </Pressable>
        </View>
        {levOpen ? (
          <View style={styles.levPop}>
            <View style={styles.tkRow}>
              <Text style={styles.tkLabel}>Leverage</Text>
            </View>
            <DottedSlider
              value={lev}
              min={1}
              max={Math.max(maxLev, 1)}
              step={1}
              disabled={levLocked}
              suffix="×"
              marks={["1×", `${maxLev}×`]}
              onChange={(n) => {
                if (!levLocked) setLeverage(clampLeverage(n, maxLev));
              }}
            />
            <Pressable style={[styles.lockBtn, levLocked ? styles.lockBtnOn : null]} onPress={() => setLevLocked((v) => !v)}>
              <Text style={styles.lockBtnText}>{levLocked ? `Unlock ${symbol}` : `Lock ${lev}× for ${symbol}`}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.tkRow}>
          <Text style={styles.tkLabel}>Available balance</Text>
          <Text style={styles.tkVal}>{account ? usd(account.risk.bufferRemaining, 2) : "—"}</Text>
        </View>

        {orderType === "limit" ? <Field value={limitPx} onChangeText={setLimitPx} placeholder="Price" keyboardType="decimal-pad" /> : null}
        {orderType === "stop" ? <Field value={triggerPx} onChangeText={setTriggerPx} placeholder={sideTab === "long" ? "Trigger price (above mark)" : "Trigger price (below mark)"} keyboardType="decimal-pad" /> : null}

        <View style={styles.sizeField}>
          <Text style={styles.sizeRead}>{size ? String(size) : "Size"}</Text>
          <Text style={styles.unit}>{symbol}</Text>
        </View>
        <DottedSlider
          value={sizePct}
          min={0}
          max={100}
          step={1}
          suffix="%"
          marks={["0%", "25%", "50%", "75%", "100%"]}
          onChange={setSizePct}
        />
        <Mute>
          {sizePct}% of buying power · {lev}× · notional {usd(notional, 0)}
        </Mute>

        <Pressable style={styles.check} onPress={() => setTpOn((v) => !v)}>
          <View style={[styles.box, tpOn ? styles.boxOn : null]}>{tpOn ? <Text style={styles.tick}>✓</Text> : null}</View>
          <Text style={styles.checkText}>Take profit / Stop loss</Text>
        </Pressable>
        {tpOn ? (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Field value={tp} onChangeText={setTp} placeholder="TP price" keyboardType="decimal-pad" />
            </View>
            <View style={{ flex: 1 }}>
              <Field value={sl} onChangeText={setSl} placeholder="SL price" keyboardType="decimal-pad" />
            </View>
          </View>
        ) : null}

        {locked ? <Mute>Daily loss limit hit. New opens pause until 00:00 UTC. Reduce-only closes still work.</Mute> : null}
        {readOnly ? (
          <Mute>Sign in from Profile, or turn Demo Mode on, to send orders. Live checkout stays on garuda.markets.</Mute>
        ) : (
          <Btn
            label={busy ? "Placing..." : locked ? "Daily loss locked" : `${sideLabel} ${symbol}`}
            tone="fire"
            disabled={busy || locked || !mark || size <= 0 || market.data?.tradable === false}
            onPress={() => void submit()}
          />
        )}
        {notice ? <Mute>{notice}</Mute> : null}

        <View style={styles.est}>
          <View style={styles.tkRow}><Text style={styles.tkLabel}>Order value</Text><Text style={styles.tkVal}>{size > 0 ? usd(notional, 2) : "—"}</Text></View>
          <View style={styles.tkRow}><Text style={styles.tkLabel}>Margin required ≈</Text><Text style={styles.tkVal}>{size > 0 ? usd(margin, 2) : "—"}</Text></View>
          <View style={styles.tkRow}><Text style={styles.tkLabel}>Est. liq</Text><Text style={styles.tkVal}>{liq ? px(liq, symbol) : "—"}</Text></View>
        </View>
      </Card>

      <View style={styles.bookTabs}>
        {(["positions", "orders"] as const).map((id) => (
          <Pressable key={id} onPress={() => setBookTab(id)} style={styles.tab}>
            <Text style={[styles.tfText, bookTab === id ? styles.tfOn : null]}>{id === "positions" ? "Positions" : "Orders"}</Text>
            {bookTab === id ? <View style={styles.tfDots}><View style={styles.tfDot} /><View style={styles.tfDot} /><View style={styles.tfDot} /></View> : null}
          </Pressable>
        ))}
      </View>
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
                tone="fire"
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
  sym: { color: colors.bone, fontSize: 16, fontFamily: fonts.sansSemibold },
  mark: { color: colors.bone, fontSize: 22, fontFamily: fonts.pixel, letterSpacing: -0.5 },
  tfRow: { flexDirection: "row", gap: 4, alignItems: "center" },
  tf: { paddingHorizontal: 10, paddingTop: 4, paddingBottom: 2, alignItems: "center" },
  tfText: { color: "#8B8E98", fontSize: 12, fontFamily: fonts.sans },
  tfOn: { color: "#F1F1F4" },
  tfDots: { flexDirection: "row", gap: 4, marginTop: 3 },
  tfDot: { width: 2, height: 2, borderRadius: 1, backgroundColor: "#F1F1F4" },
  tkRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  tkLabel: { color: "#B9BBC5", fontSize: 13, fontFamily: fonts.sans },
  tkVal: { color: "#F1F1F4", fontSize: 13, fontFamily: fonts.sansMed },
  levBtn: {
    height: 30,
    minWidth: 60,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.hairlineStrong,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.02)",
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 6,
  },
  levLocked: { borderColor: "rgba(231,195,106,0.4)" },
  levBtnText: { color: "#EEEEEE", fontSize: 12, fontFamily: fonts.sans },
  lockIc: { color: colors.lock, fontSize: 11 },
  levPop: {
    gap: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: 12,
    backgroundColor: colors.dropdown,
  },
  lockBtn: {
    height: 32,
    borderWidth: 1,
    borderColor: colors.hairlineStrong,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.02)",
  },
  lockBtnOn: { borderColor: "rgba(231,195,106,0.53)" },
  lockBtnText: { color: "#EEEEEE", fontSize: 12, fontFamily: fonts.sansMed },
  sizeField: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.field,
    backgroundColor: colors.raised,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sizeRead: { color: colors.bone, fontSize: 15, fontFamily: fonts.sans },
  unit: { color: "#B9BBC5", fontSize: 12, fontFamily: fonts.sansMed },
  check: { flexDirection: "row", alignItems: "center", gap: 10 },
  box: { width: 18, height: 18, borderRadius: 5, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)", alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: "#EEEEF3", borderColor: "#EEEEF3" },
  tick: { color: colors.ink, fontSize: 11, fontWeight: "700" },
  checkText: { color: "#C9CBD2", fontSize: 13, fontFamily: fonts.sans },
  est: { gap: 10, paddingTop: 16, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.035)" },
  bookTabs: { flexDirection: "row", gap: 18, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.035)" },
  tab: { paddingBottom: 8, alignItems: "center" },
});
