import { useFonts } from "expo-font";
import { DarkTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SessionProvider } from "../lib/session";
import { colors } from "../lib/theme";

SplashScreen.preventAutoHideAsync();

const theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bgDeep,
    card: colors.card,
    text: colors.bone,
    border: colors.hairline,
    primary: colors.fire,
  },
};

export default function RootLayout() {
  const [loaded, error] = useFonts({
    "GeistPixel-Circle": require("../../assets/fonts/GeistPixel-Circle.ttf"),
    Inter: require("../../assets/fonts/Inter-400.ttf"),
    "Inter-Medium": require("../../assets/fonts/Inter-500.ttf"),
    "Inter-SemiBold": require("../../assets/fonts/Inter-600.ttf"),
  });

  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync();
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bgDeep }}>
      <ThemeProvider value={theme}>
        <SessionProvider>
          <StatusBar style="light" />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bgDeep } }}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="index" />
          </Stack>
        </SessionProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
