import { StyleSheet, Text, View } from "react-native";
import { useNow } from "../hooks/useNow";
import { dailyLockedOf } from "../lib/battle";
import { hms, msToUtcReset, pct, usd } from "../lib/format";
import { colors, fonts } from "../lib/theme";
import type { ChallengeState } from "../lib/types";

const SEGS = 18;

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
    <View style={[styles.segBar, reverse ? { flexDirection: "row-reverse" } : null]}>
      {Array.from({ length: SEGS }, (_, i) => (
        <View key={i} style={[styles.seg, i < lit ? { backgroundColor: color } : null]} />
      ))}
    </View>
  );
}

function Tile({
  label,
  big,
  of,
  fraction,
  color,
  rows,
  note,
}: {
  label: string;
  big: string;
  of?: string;
  fraction: number;
  color: string;
  rows: [string, string][];
  note: string;
}) {
  return (
    <View style={styles.hud}>
      <Text style={styles.lbl}>{label}</Text>
      <Text style={styles.big}>
        {big}
        {of ? <Text style={styles.of}> / {of}</Text> : null}
      </Text>
      <View style={styles.meter}>
        <View style={[styles.meterFill, { width: `${Math.max(0, Math.min(1, fraction)) * 100}%`, backgroundColor: color }]} />
      </View>
      {rows.map(([k, v]) => (
        <View key={k} style={styles.kv}>
          <Text style={styles.k}>{k}</Text>
          <Text style={styles.v}>{v}</Text>
        </View>
      ))}
      <Text style={styles.note}>{note}</Text>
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
  const ddLimit = r.startingBalance - r.drawdownFloor;
  const dailyUsedUsd = dailyUsed * r.dailyLossLimit;
  const ddUsedUsd = ddUsed * ddLimit;

  return (
    <View style={styles.wrap}>
      {locked ? (
        <View style={styles.lock}>
          <Text style={styles.lockBody}>Daily loss limit hit — trading unlocks in {reset} (00:00 UTC)</Text>
        </View>
      ) : null}
      <View style={styles.grid}>
        <Tile
          label="Profit target (closed)"
          big={usd(Math.max(0, r.balance - r.startingBalance))}
          of={target !== null ? usd((r.targetEquity ?? r.startingBalance) - r.startingBalance) : undefined}
          fraction={Math.max(0, target ?? 0)}
          color={colors.fire}
          rows={[["Closed balance", usd(r.balance)], ["Progress", pct(target ?? 0)]]}
          note="Only closed trades count"
        />
        <Tile
          label="Daily loss"
          big={usd(dailyUsedUsd)}
          of={usd(r.dailyLossLimit)}
          fraction={dailyUsed}
          color="#C7CBD5"
          rows={[["Buffer", usd(Math.max(0, r.dailyRemaining))], ["Used", pct(dailyUsed, 0)], ["Reset", reset]]}
          note={locked ? `Daily lock · unlocks in ${reset}` : `Knight HP · resets in ${reset} · 00:00 UTC`}
        />
        <Tile
          label="Max drawdown"
          big={usd(ddUsedUsd)}
          of={usd(ddLimit)}
          fraction={ddUsed}
          color="#9A9CA6"
          rows={[["Buffer", usd(Math.max(0, ddLimit - ddUsedUsd))], ["Used", pct(ddUsed, 0)]]}
          note={`Armor · static from ${usd(r.startingBalance)}`}
        />
        <Tile
          label="Account"
          big={usd(account.account.balance)}
          fraction={0}
          color={colors.fire}
          rows={[
            ["Equity", usd(account.account.equity, 2)],
            ["Unrealised", `${account.account.unrealizedPnl >= 0 ? "+" : ""}${usd(account.account.unrealizedPnl, 2)}`],
            ["Leverage", `${account.account.effectiveLeverage.toFixed(2)}x`],
          ]}
          note="UTC reset 00:00"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  hud: {
    width: "48%",
    flexGrow: 1,
    minWidth: 150,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: 10,
    padding: 14,
    gap: 6,
  },
  lbl: { color: "#B9BBC5", fontSize: 13, fontFamily: fonts.sans },
  big: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 24, letterSpacing: -1, marginTop: 4 },
  of: { color: "#8B8E98", fontFamily: fonts.sans, fontSize: 13, letterSpacing: 0 },
  meter: { height: 4, borderRadius: 999, backgroundColor: colors.emphasized, overflow: "hidden", marginVertical: 6 },
  meterFill: { height: 4, borderRadius: 999 },
  kv: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  k: { color: "#8B8E98", fontSize: 12, fontFamily: fonts.sans },
  v: { color: "#F1F1F4", fontSize: 12, fontFamily: fonts.sansMed },
  note: { color: "#6B6E76", fontSize: 11, fontFamily: fonts.sans, marginTop: 4 },
  segBar: { flexDirection: "row", gap: 3, height: 9, width: "100%" },
  seg: { flex: 1, borderRadius: 2, backgroundColor: "#ffffff12" },
  lock: {
    borderRadius: 10,
    backgroundColor: colors.raised,
    padding: 12,
  },
  lockBody: { color: "#C9CBD2", fontSize: 13, fontFamily: fonts.sans },
});
