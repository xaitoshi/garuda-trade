import { Image, ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LOGO_MARK } from "../lib/art";
import { colors, fonts, space } from "../lib/theme";

export function BrandHeader({ kicker, title }: { kicker?: string; title: string }) {
  return (
    <View style={styles.brand}>
      <View style={styles.brandRow}>
        <Image source={LOGO_MARK} style={styles.logo} resizeMode="contain" />
        <Text style={styles.wordmark}>GARUDA</Text>
      </View>
      {kicker ? <Text style={styles.kicker}>{kicker}</Text> : null}
      <Text style={styles.screenTitle}>{title}</Text>
    </View>
  );
}

export function Screen({
  children,
  scroll = true,
  style,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  style?: ViewStyle;
}) {
  const body = scroll ? (
    <ScrollView contentContainerStyle={[styles.content, style]} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.content, { flex: 1 }, style]}>{children}</View>
  );
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {body}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, paddingBottom: 108, gap: space.md },
  brand: { gap: 6, marginBottom: 4 },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  logo: { width: 22, height: 36 },
  wordmark: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 22, letterSpacing: 1.4 },
  kicker: { color: colors.ember, fontFamily: fonts.pixel, fontSize: 12, letterSpacing: 1.4, marginTop: 8 },
  screenTitle: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 34, letterSpacing: -0.6 },
});
