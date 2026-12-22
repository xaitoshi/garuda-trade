import { Pressable, StyleSheet, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
import { colors, fonts, radius, space } from "../lib/theme";

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Label({ children }: { children: React.ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

export function Title({ children }: { children: React.ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Pixel({ children, style }: { children: React.ReactNode; style?: TextStyle }) {
  return <Text style={[styles.pixel, style]}>{children}</Text>;
}

export function Mute({ children, style }: { children: React.ReactNode; style?: TextStyle }) {
  return <Text style={[styles.mute, style]}>{children}</Text>;
}

/** Terminal chip: 8px radius, hairline, no capsule fill. */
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
    <Pressable onPress={onPress} style={[styles.chip, on ? styles.chipOn : null]}>
      <Text style={[styles.chipText, on ? styles.chipTextOn : null]}>{label}</Text>
      {on ? <View style={styles.dots}><View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} /></View> : null}
    </Pressable>
  );
}

export function SideToggle({
  side,
  onChange,
}: {
  side: "long" | "short";
  onChange: (side: "long" | "short") => void;
}) {
  return (
    <View style={styles.seg}>
      <Pressable
        onPress={() => onChange("long")}
        style={[styles.segBtn, side === "long" ? styles.longOn : null]}
      >
        <Text style={[styles.segText, side === "long" ? { color: colors.profit } : null]}>Buy / Long</Text>
      </Pressable>
      <Pressable
        onPress={() => onChange("short")}
        style={[styles.segBtn, side === "short" ? styles.shortOn : null]}
      >
        <Text style={[styles.segText, side === "short" ? { color: colors.loss } : null]}>Sell / Short</Text>
      </Pressable>
    </View>
  );
}

export function OrderTabs({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const tabs = [
    { id: "limit", label: "Limit" },
    { id: "market", label: "Market" },
    { id: "stop", label: "Stop" },
  ];
  return (
    <View style={styles.tabs}>
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <Pressable key={t.id} onPress={() => onChange(t.id)} style={styles.tab}>
            <Text style={[styles.tabText, on ? styles.tabTextOn : null]}>{t.label}</Text>
            {on ? <View style={styles.dots}><View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} /></View> : <View style={{ height: 8 }} />}
          </Pressable>
        );
      })}
    </View>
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
  tone?: "ghost" | "ember" | "profit" | "loss" | "bone" | "fire";
  disabled?: boolean;
}) {
  const fire = tone === "fire" || tone === "bone" || tone === "ember" || tone === "profit" || tone === "loss";
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.btn, fire ? styles.btnFire : styles.btnGhost, disabled ? styles.btnOff : null]}
    >
      <Text style={[styles.btnText, fire && !disabled ? { color: colors.ink } : null, disabled ? { color: "#9296A3" } : null]}>{label}</Text>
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
      placeholderTextColor="#6B6E76"
      keyboardType={keyboardType}
      autoCapitalize="none"
      autoCorrect={false}
      style={styles.input}
    />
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
  label: { color: colors.mute, fontSize: 12, fontFamily: fonts.sans },
  title: { color: colors.bone, fontSize: 32, fontFamily: fonts.pixel, letterSpacing: -1 },
  pixel: { color: colors.bone, fontFamily: fonts.pixel, letterSpacing: -0.4 },
  mute: { color: colors.mute, fontSize: 13, lineHeight: 18, fontFamily: fonts.sans },
  chip: {
    height: 30,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.hairlineStrong,
    backgroundColor: "rgba(255,255,255,0.02)",
    borderRadius: radius.md,
    justifyContent: "center",
    alignItems: "center",
  },
  chipOn: { borderColor: "rgba(255,255,255,0.25)", backgroundColor: "rgba(255,255,255,0.06)" },
  chipText: { color: "#B9BBC5", fontSize: 12, fontFamily: fonts.sans },
  chipTextOn: { color: colors.bone },
  dots: { flexDirection: "row", gap: 4, marginTop: 3 },
  dot: { width: 2, height: 2, borderRadius: 1, backgroundColor: colors.bone },
  seg: {
    flexDirection: "row",
    gap: 5,
    padding: 4,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
  },
  segBtn: { flex: 1, minHeight: 40, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  longOn: { backgroundColor: "rgba(60,227,98,0.125)", borderWidth: 1, borderColor: "rgba(60,227,98,0.2)" },
  shortOn: { backgroundColor: "rgba(255,73,83,0.125)", borderWidth: 1, borderColor: "rgba(255,73,83,0.2)" },
  segText: { color: "#8B8E98", fontSize: 13, fontFamily: fonts.sansMed },
  tabs: { flexDirection: "row", gap: 22, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.035)" },
  tab: { paddingTop: 6, paddingBottom: 8, alignItems: "center" },
  tabText: { color: "#8B8E98", fontSize: 13, fontFamily: fonts.sans },
  tabTextOn: { color: "#F1F1F4", fontFamily: fonts.sansMed },
  btn: {
    minHeight: 47,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  btnFire: { backgroundColor: colors.fire },
  btnGhost: { backgroundColor: colors.raised },
  btnOff: { backgroundColor: colors.emphasized, borderWidth: 1, borderColor: colors.field },
  btnText: { color: "#EEEEEE", fontFamily: fonts.sansSemibold, fontSize: 13 },
  input: {
    minHeight: 44,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.field,
    backgroundColor: colors.raised,
    color: colors.bone,
    paddingHorizontal: 12,
    fontSize: 15,
    fontFamily: fonts.sans,
  },
});
