import { Tabs } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tapSelect } from "../../lib/haptics";
import { colors, fonts } from "../../lib/theme";

const TABS = [
  { name: "markets", label: "MKT" },
  { name: "trade", label: "TRD" },
  { name: "accounts", label: "ACT" },
  { name: "profile", label: "YOU" },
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
  const slot = width ? (width - 12) / TABS.length : 0;

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(10, insets.bottom) }]}>
      <View style={styles.track} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {slot > 0 ? (
          <Animated.View
            style={[
              styles.thumb,
              { width: slot, transform: [{ translateX: Animated.multiply(slide, slot) }] },
            ]}
          />
        ) : null}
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
  bar: {
    backgroundColor: colors.bgDeep,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  track: {
    flexDirection: "row",
    backgroundColor: colors.cardAlt,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 6,
    position: "relative",
  },
  thumb: {
    position: "absolute",
    top: 6,
    left: 6,
    bottom: 6,
    borderRadius: 999,
    backgroundColor: colors.bone,
  },
  item: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", zIndex: 1 },
  label: { color: colors.mute, fontFamily: fonts.pixel, fontSize: 13, letterSpacing: 0.8 },
  labelOn: { color: colors.bgDeep },
});
