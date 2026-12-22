import * as WebBrowser from "expo-web-browser";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Screen } from "../../components/Screen";
import { Btn, Card, Label, Mute, ProgressBar, Title } from "../../components/ui";
import { WEB_CHALLENGES } from "../../lib/config";
import { pct, tierLabel, usd, usdSigned } from "../../lib/format";
import { tapLight, tapMedium } from "../../lib/haptics";
import { pathProgress, pathRequirements } from "../../lib/path";
import { useSession } from "../../lib/session";
import { colors, fonts } from "../../lib/theme";

export default function AccountsScreen() {
  const { accounts, account, setChallengeId, demoMode, signedIn } = useSession();

  return (
    <Screen>
      <Label>Barracks</Label>
      <Title pixel>Accounts</Title>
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
            <Card style={selected ? { borderColor: colors.ember } : undefined}>
              <View style={styles.head}>
                <View>
                  <Text style={styles.name}>{c.knight}</Text>
                  <Mute>
                    {tierLabel(c.tier)} · {c.stage} · {c.status}
                  </Mute>
                </View>
                <Text style={styles.eq}>{usd(c.account.equity, 0)}</Text>
              </View>
              <Mute>PnL {usdSigned(c.risk.profitLoss, 0)}</Mute>
              <View style={{ gap: 6, marginTop: 10 }}>
                <Mute>Daily drawdown {pct(c.risk.dailyUsedPct, 0)}</Mute>
                <ProgressBar fraction={c.risk.dailyUsedPct} tone={c.risk.dailyUsedPct > 0.8 ? "loss" : "ember"} />
                <Mute>Max drawdown {pct(c.risk.drawdownUsedPct, 0)}</Mute>
                <ProgressBar fraction={c.risk.drawdownUsedPct} tone={c.risk.drawdownUsedPct > 0.8 ? "loss" : "ember"} />
              </View>
              {path && c.stage === "evaluation" ? (
                <View style={{ gap: 8, marginTop: 12 }}>
                  <Mute>
                    Path to Funded · {progress?.met ?? 0} of {progress?.total ?? 0} met
                    {c.tier === "pixel_knight" ? " · no consistency rule" : ""}
                  </Mute>
                  <ProgressBar fraction={progress?.fraction ?? 0} tone="profit" />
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
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 6 },
  name: { color: colors.bone, fontSize: 20, fontWeight: "700", fontFamily: fonts.pixel },
  eq: { color: colors.bone, fontSize: 20, fontWeight: "700" },
  req: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  reqLabel: { color: colors.bone, fontWeight: "600" },
});
