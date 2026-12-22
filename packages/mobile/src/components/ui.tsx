import { Pressable, StyleSheet, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
import { colors, fonts, radius, space } from "../lib/theme";

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Label({ children }: { children: React.ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

export function Title({ children, pixel }: { children: React.ReactNode; pixel?: boolean }) {
  return <Text style={[styles.title, pixel ? { fontFamily: fonts.pixel } : null]}>{children}</Text>;
}

export function Mute({ children, style }: { children: React.ReactNode; style?: TextStyle }) {
  return <Text style={[styles.mute, style]}>{children}</Text>;
}

export function Pill({
  label,
  on,
  onPress,
}: {
  label: string;
  on?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={[styles.pill, on ? styles.pillOn : null]}>
      <Text style={[styles.pillText, on ? styles.pillTextOn : null]}>{label}</Text>
    </Pressable>
  );
}

export function Btn({
  label,
  onPress,
  tone = "ghost",
  disabled,
}: {
  label: string;
  onPress?: () => void;
  tone?: "ghost" | "ember" | "profit" | "loss";
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[
        styles.btn,
        tone === "ember" ? styles.btnEmber : null,
        tone === "profit" ? styles.btnProfit : null,
        tone === "loss" ? styles.btnLoss : null,
        disabled ? { opacity: 0.45 } : null,
      ]}
    >
      <Text
        style={[
          styles.btnText,
          tone === "ember" || tone === "profit" || tone === "loss" ? { color: colors.bgDeep } : null,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Field({
  value,
  onChangeText,
  placeholder,
  keyboardType,
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  keyboardType?: "default" | "numeric" | "decimal-pad";
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.dim}
      keyboardType={keyboardType}
      autoCapitalize="none"
      autoCorrect={false}
      style={styles.input}
    />
  );
}

export function ProgressBar({ fraction, tone = "ember" }: { fraction: number; tone?: "ember" | "profit" | "loss" }) {
  const pct = Math.max(0, Math.min(1, fraction));
  const fill = tone === "profit" ? colors.profit : tone === "loss" ? colors.loss : colors.ember;
  return (
    <View style={styles.bar}>
      <View style={[styles.barFill, { width: `${pct * 100}%`, backgroundColor: fill }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  label: { color: colors.mute, fontSize: 12, letterSpacing: 0.4, textTransform: "uppercase" },
  title: { color: colors.bone, fontSize: 28, fontWeight: "600" },
  mute: { color: colors.mute, fontSize: 13, lineHeight: 18 },
  pill: {
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.card,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 36,
    justifyContent: "center",
  },
  pillOn: { backgroundColor: colors.bone, borderColor: colors.bone },
  pillText: { color: colors.mute, fontSize: 13, fontWeight: "600" },
  pillTextOn: { color: colors.bgDeep },
  btn: {
    minHeight: 48,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    backgroundColor: colors.cardAlt,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  btnEmber: { backgroundColor: colors.ember, borderColor: colors.ember },
  btnProfit: { backgroundColor: colors.profit, borderColor: colors.profit },
  btnLoss: { backgroundColor: colors.loss, borderColor: colors.loss },
  btnText: { color: colors.bone, fontWeight: "700", fontSize: 15 },
  input: {
    minHeight: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.bgDeep,
    color: colors.bone,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  bar: { height: 8, borderRadius: 99, backgroundColor: colors.cardAlt, overflow: "hidden" },
  barFill: { height: 8, borderRadius: 99 },
});
