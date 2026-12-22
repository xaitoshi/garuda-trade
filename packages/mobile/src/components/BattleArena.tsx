import { useEffect, useRef } from "react";
import { Animated, Image, Platform, StyleSheet, Text, View } from "react-native";
import { knightArt, PHOENIX_ART } from "../lib/art";
import { arenaStatus, artKey, artState, knightHp, phoenixHp } from "../lib/battle";
import { usd } from "../lib/format";
import { colors, fonts } from "../lib/theme";
import type { ChallengeState } from "../lib/types";
import { SegBar } from "./HealthBars";

export function BattleArena({
  account,
  symbol,
  compact,
}: {
  account: ChallengeState;
  symbol: string;
  compact?: boolean;
}) {
  const status = arenaStatus(account);
  const kHp = knightHp(account);
  const bHp = phoenixHp(account);
  const kLeft = Math.max(0, account.risk.drawdownRemaining < account.risk.dailyRemaining ? account.risk.drawdownRemaining : account.risk.dailyRemaining);
  const toGo = account.risk.targetEquity !== null ? Math.max(0, account.risk.targetEquity - account.risk.balance) : Math.max(0, account.risk.profitLoss);
  const pnl = account.account.unrealizedPnl + (account.risk.balance - account.risk.startingBalance);
  const breath = useRef(new Animated.Value(0)).current;
  const lunge = useRef(new Animated.Value(0)).current;
  const prevPnl = useRef(pnl);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: 1600, useNativeDriver: Platform.OS !== "web" }),
        Animated.timing(breath, { toValue: 0, duration: 1600, useNativeDriver: Platform.OS !== "web" }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [breath]);

  useEffect(() => {
    const d = pnl - prevPnl.current;
    prevPnl.current = pnl;
    if (Math.abs(d) < 0.5) return;
    lunge.setValue(d > 0 ? 1 : -1);
    Animated.spring(lunge, { toValue: 0, friction: 5, tension: 80, useNativeDriver: Platform.OS !== "web" }).start();
  }, [pnl, lunge]);

  const knightShift = lunge.interpolate({ inputRange: [-1, 0, 1], outputRange: [-8, 0, 10] });
  const phoenixShift = lunge.interpolate({ inputRange: [-1, 0, 1], outputRange: [10, 0, -8] });
  const breathScale = breath.interpolate({ inputRange: [0, 1], outputRange: [1, 1.035] });
  const portrait = compact ? 58 : 72;

  return (
    <View style={styles.stage}>
      <View style={styles.grid} pointerEvents="none">
        {Array.from({ length: 48 }, (_, i) => (
          <View key={i} style={styles.dot} />
        ))}
      </View>
      <View style={styles.fighters}>
        <Animated.View style={[styles.side, { transform: [{ translateX: knightShift }, { scale: breathScale }] }]}>
          <View style={[styles.por, { width: portrait, height: portrait, borderRadius: portrait / 2 }]}>
            <Image source={knightArt(artKey(account.tier), artState(account))} style={{ width: portrait * 1.25, height: portrait * 1.25 }} resizeMode="cover" />
          </View>
          <View style={styles.info}>
            <Text style={styles.name} numberOfLines={1}>
              {account.knight}
            </Text>
            <SegBar fraction={kHp / 100} color={kHp < 25 ? colors.loss : colors.knight} />
            <Text style={styles.stat} numberOfLines={1}>{usd(kLeft, 0)}</Text>
            <Text style={styles.statHint} numberOfLines={1}>{account.risk.drawdownRemaining < account.risk.dailyRemaining ? "to max drawdown" : "daily buffer"}</Text>
          </View>
        </Animated.View>
        <Text style={styles.vs}>VS</Text>
        <Animated.View style={[styles.side, styles.sideRight, { transform: [{ translateX: phoenixShift }, { scale: breathScale }] }]}>
          <View style={[styles.por, { width: portrait, height: portrait, borderRadius: portrait / 2 }]}>
            <Image source={PHOENIX_ART} style={{ width: portrait, height: portrait, transform: [{ scaleX: -1 }] }} resizeMode="contain" />
          </View>
          <View style={[styles.info, { alignItems: "flex-end" }]}>
            <Text style={[styles.name, bHp < 25 && bHp > 0 ? { color: colors.phoenix } : null]} numberOfLines={1}>
              {bHp <= 0 ? "The Phoenix · slain" : bHp < 25 ? "The Phoenix · enraged" : "The Phoenix"}
            </Text>
            <SegBar fraction={bHp / 100} color={colors.phoenix} reverse />
            <Text style={[styles.stat, { color: colors.phoenix }]} numberOfLines={1}>{account.risk.targetEquity !== null ? usd(toGo, 0) : usd(account.risk.profitLoss, 0)}</Text>
            <Text style={styles.statHint} numberOfLines={1}>{account.risk.targetEquity !== null ? (bHp <= 0 ? "target hit" : "to go") : "profit"}</Text>
          </View>
        </Animated.View>
      </View>
      <Text style={styles.status}>{status}</Text>
      <View style={styles.ground} />
      <View style={styles.foot}>
        <Text style={styles.footText}>Account · {account.demo ? "Demo" : account.tier.replace("_", " ")}</Text>
        <Text style={styles.footText}>Live · {symbol}-PERP</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    backgroundColor: "#0B0B0C",
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: 10,
    padding: 12,
    overflow: "hidden",
    gap: 10,
  },
  grid: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    flexWrap: "wrap",
    opacity: 0.35,
    padding: 8,
    gap: 12,
  },
  dot: { width: 2, height: 2, borderRadius: 1, backgroundColor: "#ffffff22" },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  arena: { color: colors.mute, fontFamily: fonts.pixel, fontSize: 13, letterSpacing: 1 },
  badge: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  badgeOn: { borderColor: "rgba(255,90,31,0.45)", backgroundColor: "rgba(255,90,31,0.1)" },
  badgeBad: { borderColor: "rgba(255,73,83,0.45)", backgroundColor: "rgba(255,73,83,0.1)" },
  badgeGood: { borderColor: "rgba(60,227,98,0.45)", backgroundColor: "rgba(60,227,98,0.1)" },
  badgeText: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 11, letterSpacing: 0.8 },
  fighters: { flexDirection: "row", alignItems: "center", gap: 8 },
  por: { alignItems: "center", justifyContent: "center", overflow: "hidden", backgroundColor: "#111" },
  side: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  sideRight: { flexDirection: "row-reverse" },
  info: { flex: 1, gap: 5, minWidth: 72 },
  vs: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 18, letterSpacing: -1 },
  name: { color: "#9A9CA6", fontSize: 11, fontFamily: fonts.sans, maxWidth: "100%" },
  stat: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 17, letterSpacing: -1 },
  statHint: { color: "#787D88", fontFamily: fonts.sans, fontSize: 11 },
  status: { color: colors.mute, fontFamily: fonts.sans, fontSize: 11, textAlign: "center" },
  ground: { height: 1, borderStyle: "dotted", borderWidth: 0.5, borderColor: "#ffffff22" },
  foot: { flexDirection: "row", justifyContent: "space-between" },
  footText: { color: colors.dim, fontSize: 11 },
});
