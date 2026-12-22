import { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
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

export function Segmented({
  options,
  value,
  onChange,
}: {
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const idx = Math.max(0, options.findIndex((o) => o.id === value));
  const [width, setWidth] = useState(0);
  const slide = useRef(new Animated.Value(idx)).current;
  useEffect(() => {
    Animated.spring(slide, { toValue: idx, useNativeDriver: Platform.OS !== "web", friction: 8, tension: 80 }).start();
  }, [idx, slide]);
  const slot = options.length && width ? (width - 8) / options.length : 0;
  return (
    <View
      style={styles.seg}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {slot > 0 ? (
        <Animated.View
          style={[
            styles.segThumb,
            {
              width: slot,
              transform: [{ translateX: Animated.multiply(slide, slot) }],
            },
          ]}
        />
      ) : null}
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable key={o.id} style={styles.segItem} onPress={() => onChange(o.id)}>
            <Text style={[styles.segText, on ? styles.segTextOn : null]}>{o.label}</Text>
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
  tone?: "ghost" | "ember" | "profit" | "loss" | "bone";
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
        tone === "bone" ? styles.btnBone : null,
        disabled ? { opacity: 0.45 } : null,
      ]}
    >
      <Text
        style={[
          styles.btnText,
          tone === "ember" || tone === "profit" || tone === "loss" ? { color: colors.bgDeep } : null,
          tone === "bone" ? { color: colors.bgDeep } : null,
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

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  label: { color: colors.mute, fontSize: 12, letterSpacing: 1.2, fontFamily: fonts.pixel },
  title: { color: colors.bone, fontSize: 32, fontFamily: fonts.pixel, letterSpacing: -0.5 },
  pixel: { color: colors.bone, fontFamily: fonts.pixel, letterSpacing: -0.4 },
  mute: { color: colors.mute, fontSize: 13, lineHeight: 18 },
  pill: {
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.cardAlt,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 36,
    justifyContent: "center",
  },
  pillOn: { backgroundColor: colors.bone, borderColor: colors.bone },
  pillText: { color: colors.mute, fontSize: 13, fontWeight: "600" },
  pillTextOn: { color: colors.bgDeep },
  seg: {
    flexDirection: "row",
    backgroundColor: colors.cardAlt,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 4,
    position: "relative",
    overflow: "hidden",
  },
  segThumb: {
    position: "absolute",
    top: 4,
    left: 4,
    bottom: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.bone,
  },
  segItem: { flex: 1, minHeight: 36, alignItems: "center", justifyContent: "center", zIndex: 1 },
  segText: { color: colors.mute, fontSize: 13, fontWeight: "600" },
  segTextOn: { color: colors.bgDeep },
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
  btnBone: { backgroundColor: colors.bone, borderColor: colors.bone },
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
});
