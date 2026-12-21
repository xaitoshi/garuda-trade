import { useSyncExternalStore } from "react";

/** Terminal candle pane. Missing or junk storage stays on the candlestick chart. */
export type ChartTheme = "default" | "dotted" | "ascii";

export const CHART_THEME_KEY = "garuda.chartTheme";

export const CHART_THEMES: { id: ChartTheme; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "dotted", label: "Dotted" },
  { id: "ascii", label: "ASCII" },
];

type GetStore = { getItem(key: string): string | null };
type SetStore = { setItem(key: string, value: string): void };

const listeners = new Set<() => void>();
let memory: ChartTheme | null = null;

function safeLocal(): (GetStore & SetStore) | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function chartThemeFromStored(raw: string | null | undefined): ChartTheme {
  return raw === "dotted" || raw === "ascii" ? raw : "default";
}

export function readChartTheme(storage?: GetStore | null): ChartTheme {
  try {
    const store = storage === undefined ? safeLocal() : storage;
    if (!store) return memory ?? "default";
    return chartThemeFromStored(store.getItem(CHART_THEME_KEY));
  } catch {
    return memory ?? "default";
  }
}

export function writeChartTheme(theme: ChartTheme, storage?: SetStore | null): void {
  try {
    const store = storage === undefined ? safeLocal() : storage;
    store?.setItem(CHART_THEME_KEY, theme);
  } catch {
    /* private mode */
  }
}

function emit(): void {
  for (const fn of listeners) fn();
}

/** Current theme. First read hydrates from localStorage. */
export function getChartTheme(): ChartTheme {
  if (memory === null) memory = readChartTheme();
  return memory;
}

export function setChartTheme(theme: ChartTheme, storage?: SetStore | null): void {
  const next = chartThemeFromStored(theme);
  memory = next;
  writeChartTheme(next, storage);
  emit();
}

export function subscribeChartTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

let watching = false;

function watchStorage(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("storage", (e) => {
    if (e.key !== CHART_THEME_KEY && e.key !== null) return;
    memory = chartThemeFromStored(e.newValue);
    emit();
  });
}

export function useChartTheme(): ChartTheme {
  watchStorage();
  return useSyncExternalStore(subscribeChartTheme, getChartTheme, () => "default");
}

/** Test helper: drop the in-memory cache so the next read hits storage. */
export function resetChartThemeMemory(): void {
  memory = null;
}
