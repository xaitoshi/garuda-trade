import * as WebBrowser from "expo-web-browser";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { BattleArena } from "../../components/BattleArena";
import { CombatTicker } from "../../components/CombatTicker";
import { HealthBars } from "../../components/HealthBars";
import { BrandHeader, Screen } from "../../components/Screen";
import { Btn, Card, Mute } from "../../components/ui";
import { WEB_CHALLENGES } from "../../lib/config";
import { usd, usdSigned } from "../../lib/format";
import { tapLight, tapMedium } from "../../lib/haptics";
import { pathProgress, pathRequirements } from "../../lib/path";
import { useSession } from "../../lib/session";
import { colors, fonts } from "../../lib/theme";

export default function AccountsScreen() {
  const { accounts, account, setChallengeId, demoMode, signedIn, symbol } = useSession();

  return (
    <Screen>
      <BrandHeader kicker="KNIGHT ROSTER" title="BARRACKS" />
      <Mute>
        {demoMode
          ? "Guest preview: Demo $5,000 and Pixel Knight $1,000. Pixel Knight has no best-day consistency rule."
          : signedIn
            ? "Live eval and funded accounts for this session."
            : "Sign in from Profile to load your knights, or keep Demo Mode on."}
      </Mute>
      {accounts.map((c) => {
        const selected = account?.id === c.id;
        const path = c.pathToFunded;
        const progress = path ? pathProgress(path, c.tier) : null;
        return (
          <Pressable
            key={c.id}
            onPress={() => {
              void tapLight();
              setChallengeId(c.id);
            }}
          >
            <Card style={selected ? styles.active : undefined}>
              {selected ? <BattleArena account={c} symbol={symbol} /> : null}
              {selected ? <View style={{ height: 12 }} /> : null}
              <View style={styles.head}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{c.knight}</Text>
                  <Mute>
                    {c.tier === "pixel_knight" ? "Pixel Knight" : c.demo ? "Demo" : c.tier} · {c.stage} · {c.status}
                    {c.dailyLocked || c.risk.dailyLocked ? " · daily lock" : ""}
                  </Mute>
                </View>
                <Text style={styles.eq}>{usd(c.account.equity, 0)}</Text>
              </View>
              <Text style={[styles.pnl, { color: c.risk.profitLoss >= 0 ? colors.profit : colors.loss }]}>{usdSigned(c.risk.profitLoss, 0)}</Text>
              <View style={{ marginTop: 12 }}>
                <HealthBars account={c} />
              </View>
              {selected ? (
                <View style={{ marginTop: 12 }}>
                  <CombatTicker account={c} />
                </View>
              ) : null}
              {path && c.stage === "evaluation" ? (
                <View style={{ gap: 8, marginTop: 12 }}>
                  <Text style={styles.path}>
                    PATH TO FUNDED · {progress?.met ?? 0} OF {progress?.total ?? 0} MET
                    {c.tier === "pixel_knight" ? " · NO CONSISTENCY RULE" : ""}
                  </Text>
                  {pathRequirements(path, c.tier).map((r) => (
                    <View key={r.id} style={styles.req}>
                      <Text style={{ color: r.ok ? colors.profit : colors.mute, width: 18 }}>{r.ok ? "✓" : "·"}</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.reqLabel}>{r.label}</Text>
                        <Mute>{r.value}</Mute>
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
            </Card>
          </Pressable>
        );
      })}
      <Btn
        label="Start a challenge on garuda.markets"
        tone="ember"
        onPress={() => {
          void tapMedium();
          void WebBrowser.openBrowserAsync(WEB_CHALLENGES);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  active: { borderColor: colors.ember },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 6 },
  name: { color: colors.bone, fontSize: 22, fontFamily: fonts.pixel, letterSpacing: -0.4 },
  eq: { color: colors.bone, fontSize: 22, fontFamily: fonts.pixel, letterSpacing: -0.4 },
  pnl: { fontFamily: fonts.pixel, fontSize: 16 },
  path: { color: colors.mute, fontFamily: fonts.pixel, fontSize: 12, letterSpacing: 0.8 },
  req: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  reqLabel: { color: colors.bone, fontWeight: "600" },
});
