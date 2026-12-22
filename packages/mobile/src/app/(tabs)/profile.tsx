import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import { BrandHeader, Screen } from "../../components/Screen";
import { Btn, Card, Field, Mute } from "../../components/ui";
import { API_URL, WEB_SIGN_IN } from "../../lib/config";
import { pct, shortAddr, tierLabel, usd } from "../../lib/format";
import { tapMedium, tapSuccess } from "../../lib/haptics";
import { useSession } from "../../lib/session";
import { colors, fonts } from "../../lib/theme";

export default function ProfileScreen() {
  const session = useSession();
  const [paste, setPaste] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const rules = session.rules;

  return (
    <Screen>
      <BrandHeader kicker="ACCOUNT" title="PROFILE" />

      <Card style={{ gap: 10 }}>
        <Text style={styles.h}>SESSION</Text>
        <Mute>
          {session.signedIn
            ? `Signed in as ${session.wallet ? shortAddr(session.wallet) : "wallet session"}`
            : "Not signed in. Demo Mode lets you explore every screen."}
        </Mute>
        <View style={styles.row}>
          <Text style={styles.h}>DEMO MODE</Text>
          <Switch
            value={session.demoMode}
            onValueChange={(on) => {
              void tapMedium();
              session.setDemoMode(on);
            }}
            trackColor={{ true: colors.ember, false: colors.cardAlt }}
          />
        </View>
        <Mute>Paste a Garuda web session token, or the JSON from sessionStorage key garuda.session.</Mute>
        <Field value={paste} onChangeText={setPaste} placeholder="token or { token, wallet }" />
        <Btn
          label="Connect pasted session"
          tone="ember"
          onPress={() => {
            void (async () => {
              try {
                await session.pasteSession(paste);
                void tapSuccess();
                setMsg("Session connected.");
                setPaste("");
              } catch (e) {
                setMsg(e instanceof Error ? e.message : "Could not connect session");
              }
            })();
          }}
        />
        <Btn
          label="Open web sign-in"
          onPress={() => {
            void tapMedium();
            void WebBrowser.openBrowserAsync(WEB_SIGN_IN);
          }}
        />
        {session.signedIn ? <Btn label="Sign out" onPress={() => void session.signOut()} /> : null}
        {msg ? <Mute>{msg}</Mute> : null}
      </Card>

      <Card style={{ gap: 8 }}>
        <Text style={styles.h}>SAVED EMAIL</Text>
        <Mute>{session.email ?? (session.signedIn ? "No email saved on this wallet yet." : "Sign in to load wallet email.")}</Mute>
      </Card>

      <Card style={{ gap: 8 }}>
        <Text style={styles.h}>API ENVIRONMENT</Text>
        <Mute>{API_URL}</Mute>
        <Mute>
          {session.health
            ? `Health ok · auth ${session.health.authRequired ? "required" : "off"} · ${session.health.marketData}`
            : session.offline
              ? "API unreachable. Markets fall back to the built-in list."
              : "Checking health…"}
        </Mute>
      </Card>

      <Card style={{ gap: 8 }}>
        <Text style={styles.h}>RULES V1.8.0</Text>
        {rules ? (
          <>
            <Mute>Profit target {pct(rules.common.profitTargetPct, 0)} · Daily loss {pct(rules.common.dailyLossPct, 0)} · Max DD {pct(rules.common.maxDrawdownPct, 0)}</Mute>
            <Mute>Daily loss is a soft lock until 00:00 UTC. Max drawdown is a hard breach.</Mute>
            <Mute>Split {pct(rules.common.profitSplit, 0)} · Min payout {usd(rules.common.minPayoutUsd, 0)}</Mute>
            <Mute>Min trading days {rules.pathToFunded?.minTradingDays ?? rules.common.minTradingDays ?? 3}</Mute>
            <Mute>
              Best day: Pixel Knight none · other tiers {pct(rules.pathToFunded?.bestDayMaxShare ?? rules.common.bestDayMaxShare ?? 0.5, 0)}
            </Mute>
            {Object.values(rules.tiers).map((t) => (
              <Mute key={t.id}>
                {tierLabel(t.id)} · {usd(t.accountSize, 0)} · fee {usd(t.fee, 0)}
              </Mute>
            ))}
          </>
        ) : (
          <>
            <Mute>Profit target 10% · Daily loss 3% soft lock · Max DD 6% hard breach</Mute>
            <Mute>Daily lock resets at 00:00 UTC. Pixel Knight has no consistency rule.</Mute>
          </>
        )}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  h: { color: colors.bone, fontSize: 14, fontFamily: fonts.pixel, letterSpacing: 0.8 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
});
