import { Tabs } from "expo-router";
import { Text } from "react-native";
import { colors } from "../../lib/theme";
import { tapSelect } from "../../lib/haptics";

function TabIcon({ label, focused }: { label: string; focused: boolean }) {
  return <Text style={{ color: focused ? colors.ember : colors.mute, fontSize: 11, fontWeight: "700" }}>{label}</Text>;
}

export default function TabsLayout() {
  return (
    <Tabs
      screenListeners={{
        tabPress: () => {
          void tapSelect();
        },
      }}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.ember,
        tabBarInactiveTintColor: colors.mute,
        tabBarStyle: {
          backgroundColor: colors.bgDeep,
          borderTopColor: colors.hairline,
          height: 84,
          paddingTop: 8,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: "600" },
      }}
    >
      <Tabs.Screen name="markets" options={{ title: "Markets", tabBarIcon: ({ focused }) => <TabIcon label="MKT" focused={focused} /> }} />
      <Tabs.Screen name="trade" options={{ title: "Trade", tabBarIcon: ({ focused }) => <TabIcon label="TRD" focused={focused} /> }} />
      <Tabs.Screen name="accounts" options={{ title: "Barracks", tabBarIcon: ({ focused }) => <TabIcon label="ACT" focused={focused} /> }} />
      <Tabs.Screen name="profile" options={{ title: "Profile", tabBarIcon: ({ focused }) => <TabIcon label="YOU" focused={focused} /> }} />
    </Tabs>
  );
}
