import { StyleSheet, Text, View } from "react-native";
import { useNow } from "../hooks/useNow";
import { dailyLockedOf } from "../lib/battle";
import { hms, msToUtcReset, pct, usd } from "../lib/format";
import { colors, fonts } from "../lib/theme";
import type { ChallengeState } from "../lib/types";

const SEGS = 16;

export function SegBar({
  fraction,
  color,
  reverse,
}: {
  fraction: number;
  color: string;
  reverse?: boolean;
}) {
  const lit = Math.max(0, Math.min(SEGS, Math.ceil(Math.max(0, Math.min(1, fraction)) * SEGS - 0.001)));
  return (
    <View style={[styles.bar, reverse ? { flexDirection: "row-reverse" } : null]}>
      {Array.from({ length: SEGS }, (_, i) => (
        <View key={i} style={[styles.seg, i < lit ? { backgroundColor: color } : null]} />
      ))}
    </View>
  );
}

function Row({
  label,
  value,
  hint,
  fraction,
  color,
  remain,
}: {
  label: string;
  value: string;
  hint: string;
  fraction: number;
  color: string;
  remain?: boolean;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <Text style={styles.lbl}>{label}</Text>
        <Text style={styles.val}>{value}</Text>
      </View>
      <SegBar fraction={remain ? 1 - fraction : fraction} color={color} />
      <Text style={styles.hint}>{hint}</Text>
    </View>
  );
}

export function HealthBars({ account }: { account: ChallengeState }) {
  const now = useNow(1000);
  const reset = hms(msToUtcReset(now));
  const locked = dailyLockedOf(account);
  const r = account.risk;
  const dailyUsed = Math.max(0, r.dailyUsedPct);
  const ddUsed = Math.max(0, r.drawdownUsedPct);
  const target = r.targetProgressPct;
  const hpLeft = Math.max(0, 1 - dailyUsed);
  const armorLeft = Math.max(0, 1 - ddUsed);

  return (
    <View style={styles.wrap}>
      {locked ? (
        <View style={styles.lock}>
          <Text style={styles.lockTitle}>DAILY LOCK</Text>
          <Text style={styles.lockBody}>Trading unlocks in {reset} · 00:00 UTC</Text>
        </View>
      ) : null}
      <Row
        label="HP"
        value={`${Math.round(hpLeft * 100)}`}
        hint={locked ? `Daily Loss 3% · Soft Lock · RESETS IN ${reset}` : `Daily Loss 3% · Soft Lock · RESETS IN ${reset}`}
        fraction={dailyUsed}
        color={locked || dailyUsed > 0.8 ? colors.loss : colors.knight}
        remain
      />
      <Row
        label="ARMOR"
        value={`${Math.round(armorLeft * 100)}`}
        hint={`Max Drawdown 6% · Hard Breach · ${usd(Math.max(0, r.drawdownRemaining), 0)} buffer`}
        fraction={ddUsed}
        color={ddUsed > 0.8 ? colors.loss : colors.phoenix}
        remain
      />
      {target !== null ? (
        <Row
          label="TARGET"
          value={pct(Math.max(0, target), 0)}
          hint={`Boss · 10% profit target · ${usd(Math.max(0, (r.targetEquity ?? r.startingBalance) - r.balance), 0)} to go`}
          fraction={Math.max(0, Math.min(1, target))}
          color={colors.ember}
        />
      ) : (
        <Row
          label="TARGET"
          value={usd(r.profitLoss, 0)}
          hint="Funded · keep HP and Armor"
          fraction={0}
          color={colors.ember}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  row: { gap: 6 },
  rowHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  lbl: { color: colors.mute, fontFamily: fonts.pixel, fontSize: 13, letterSpacing: 1 },
  val: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 20, letterSpacing: -0.5 },
  hint: { color: colors.dim, fontSize: 11 },
  bar: { flexDirection: "row", gap: 3, height: 10 },
  seg: { flex: 1, borderRadius: 2, backgroundColor: "#ffffff12" },
  lock: {
    borderWidth: 1,
    borderColor: "rgba(255,73,83,0.45)",
    backgroundColor: "rgba(255,73,83,0.08)",
    borderRadius: 10,
    padding: 10,
    gap: 4,
  },
  lockTitle: { color: colors.loss, fontFamily: fonts.pixel, fontSize: 14, letterSpacing: 1 },
  lockBody: { color: colors.bone, fontSize: 13 },
});
