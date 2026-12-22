import { StyleSheet, Text, View } from "react-native";
import { useNow } from "../hooks/useNow";
import { latestCombatLine } from "../lib/battle";
import { hms, msToUtcReset } from "../lib/format";
import { colors, fonts } from "../lib/theme";
import type { ChallengeState } from "../lib/types";

export function CombatTicker({ account }: { account?: ChallengeState }) {
  const now = useNow(1000);
  const line = latestCombatLine(account, hms(msToUtcReset(now)));
  return (
    <View style={styles.wrap}>
      <Text style={styles.kicker}>COMBAT LOG</Text>
      <Text style={styles.line} numberOfLines={1}>
        {line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.card,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  kicker: { color: colors.mute, fontFamily: fonts.sans, fontSize: 12 },
  line: { color: colors.bone, fontSize: 13, fontFamily: fonts.sans },
});
