import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BrandHeader, Screen } from "../../components/Screen";
import { Field, Mute, Pill } from "../../components/ui";
import { useMarketBoard } from "../../hooks/useMarketBoard";
import { pctSigned, px } from "../../lib/format";
import { tapLight } from "../../lib/haptics";
import { MARKET_GROUPS, filterMarkets, groupMarkets, type MarketGroupId } from "../../lib/markets";
import { useSession } from "../../lib/session";
import { colors, fonts, space } from "../../lib/theme";

export default function MarketsScreen() {
  const { rows, error, source } = useMarketBoard();
  const { setSymbol, demoMode } = useSession();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<MarketGroupId>("all");

  const shown = useMemo(() => filterMarkets(rows, { group, query }), [rows, group, query]);
  const grouped = useMemo(() => groupMarkets(shown), [shown]);

  return (
    <Screen>
      <BrandHeader kicker="PHOENIX PERPS" title="MARKETS" />
      <Mute>
        {source === "live" ? "Live Phoenix and eval books." : "Showing the fallback list until the API answers."}
        {demoMode ? " Demo Mode is on." : ""}
      </Mute>
      {error ? <Mute>{error}</Mute> : null}
      <Field value={query} onChangeText={setQuery} placeholder="Search BTC, OPENAI, EURUSD…" />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pills}>
        <Pill label="All" on={group === "all"} onPress={() => { void tapLight(); setGroup("all"); }} />
        {MARKET_GROUPS.map((g) => (
          <Pill key={g.id} label={g.label} on={group === g.id} onPress={() => { void tapLight(); setGroup(g.id); }} />
        ))}
      </ScrollView>
      {grouped.map((g) => (
        <View key={g.id} style={{ gap: 8 }}>
          <Text style={styles.group}>{g.label.toUpperCase()}</Text>
          {g.markets.map((m) => {
            const up = (m.change24h ?? 0) >= 0;
            return (
              <Pressable
                key={m.symbol}
                style={styles.row}
                onPress={() => {
                  void tapLight();
                  setSymbol(m.symbol);
                  router.push("/trade");
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.sym}>{m.symbol}</Text>
                  <Text style={styles.sub}>{m.display ?? `${m.symbol}-PERP`} · {m.maxLeverage}x</Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={styles.px}>{m.mark !== undefined ? px(m.mark, m.symbol) : "—"}</Text>
                  <Text style={{ color: m.change24h === undefined ? colors.mute : up ? colors.profit : colors.loss, fontWeight: "600" }}>
                    {m.change24h === undefined ? "—" : pctSigned(m.change24h)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  pills: { gap: 8, paddingVertical: 4 },
  group: { color: colors.mute, fontSize: 12, letterSpacing: 1, fontFamily: fonts.pixel, marginTop: space.sm },
  row: {
    minHeight: 64,
    backgroundColor: colors.card,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  sym: { color: colors.bone, fontSize: 18, fontFamily: fonts.pixel, letterSpacing: -0.3 },
  sub: { color: colors.mute, fontSize: 12, marginTop: 2 },
  px: { color: colors.bone, fontSize: 18, fontFamily: fonts.pixel, letterSpacing: -0.4 },
});
