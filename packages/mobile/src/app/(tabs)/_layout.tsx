import { Tabs } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tapSelect } from "../../lib/haptics";
import { colors, fonts } from "../../lib/theme";

const TABS = [
  { name: "markets", label: "Markets" },
  { name: "trade", label: "Trade" },
  { name: "accounts", label: "Barracks" },
  { name: "profile", label: "Profile" },
] as const;

function GarudaTabBar({
  state,
  navigateToTab,
}: {
  state: { index: number; routes: { key: string; name: string }[] };
  navigateToTab: (routeKey: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const [width, setWidth] = useState(0);
  const slide = useRef(new Animated.Value(state.index)).current;
  useEffect(() => {
    Animated.spring(slide, { toValue: state.index, useNativeDriver: Platform.OS !== "web", friction: 8, tension: 90 }).start();
  }, [slide, state.index]);
  const slot = width ? width / TABS.length : 0;

  return (
    <View style={[styles.barWrap, { paddingBottom: Math.max(10, insets.bottom) }]}>
      <View style={styles.bar} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const meta = TABS.find((t) => t.name === route.name);
          return (
            <Pressable
              key={route.key}
              style={styles.item}
              onPress={() => {
                void tapSelect();
                if (!focused) navigateToTab(route.key);
              }}
            >
              <Text style={[styles.label, focused ? styles.labelOn : null]}>{meta?.label ?? route.name}</Text>
            </Pressable>
          );
        })}
        {slot > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.dots,
              { transform: [{ translateX: Animated.add(Animated.multiply(slide, slot), slot / 2 - 7) }] },
            ]}
          >
            <View style={styles.dot} />
            <View style={styles.dot} />
            <View style={styles.dot} />
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

export default function TabsLayout() {
  return (
    <Tabs
      tabBar={(props) => <GarudaTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        tabBarStyle: { display: "none" },
      }}
    >
      <Tabs.Screen name="markets" options={{ title: "Markets" }} />
      <Tabs.Screen name="trade" options={{ title: "Trade" }} />
      <Tabs.Screen name="accounts" options={{ title: "Barracks" }} />
      <Tabs.Screen name="profile" options={{ title: "Profile" }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  barWrap: {
    backgroundColor: colors.bgDeep,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  bar: {
    flexDirection: "row",
    backgroundColor: "rgba(20,21,23,0.9)",
    borderRadius: 26,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.09)",
    paddingVertical: 8,
    position: "relative",
  },
  item: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center" },
  label: { color: "#8B8E98", fontFamily: fonts.sansMed, fontSize: 11 },
  labelOn: { color: colors.bone },
  dots: { position: "absolute", bottom: 6, left: 0, flexDirection: "row", gap: 4 },
  dot: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: colors.bone },
});
