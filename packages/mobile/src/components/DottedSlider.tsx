import { useMemo, useRef, useState } from "react";
import { PanResponder, StyleSheet, Text, View } from "react-native";
import { colors, fonts } from "../lib/theme";

export function DottedSlider({
  value,
  min,
  max,
  step = 1,
  disabled,
  marks,
  suffix,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  marks?: string[];
  suffix?: string;
  onChange: (next: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const span = Math.max(max - min, step);
  const pct = Math.max(0, Math.min(1, (value - min) / span));

  const setFromX = (x: number) => {
    if (disabled) return;
    const w = Math.max(1, widthRef.current - 16);
    const raw = min + Math.max(0, Math.min(1, (x - 8) / w)) * span;
    const snapped = Math.round(raw / step) * step;
    onChange(Math.max(min, Math.min(max, Number(snapped.toFixed(4)))));
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !disabled,
        onMoveShouldSetPanResponder: () => !disabled,
        onPanResponderGrant: (e) => setFromX(e.nativeEvent.locationX),
        onPanResponderMove: (e) => setFromX(e.nativeEvent.locationX),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [disabled, min, max, step, onChange],
  );

  const cols = width > 0 ? Math.max(10, Math.floor((width - 32) / 7)) : 0;
  const lit = Math.round(pct * cols);

  return (
    <View style={styles.block}>
      <View style={styles.row}>
        <View
          style={[styles.rail, disabled ? { opacity: 0.55 } : null]}
          onLayout={(e) => {
            const next = e.nativeEvent.layout.width;
            widthRef.current = next;
            setWidth(next);
          }}
          {...pan.panHandlers}
        >
          <View style={styles.dots} pointerEvents="none">
            {Array.from({ length: 2 }, (_, row) => (
              <View key={row} style={styles.dotRow}>
                {Array.from({ length: cols }, (_, col) => (
                  <View key={col} style={[styles.dot, col < lit ? styles.dotOn : null]} />
                ))}
              </View>
            ))}
          </View>
          {width > 0 ? <View pointerEvents="none" style={[styles.thumb, { left: 8 + pct * Math.max(1, width - 16) - 4.5 }]} /> : null}
        </View>
        <Text style={styles.val}>
          {Number.isInteger(value) ? value : Math.round(value)}
          {suffix ? <Text style={styles.suffix}> {suffix}</Text> : null}
        </Text>
      </View>
      {marks?.length ? (
        <View style={styles.marks}>
          {marks.map((m) => (
            <Text key={m} style={styles.mark}>
              {m}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
  rail: {
    flex: 1,
    height: 28,
    borderRadius: 999,
    backgroundColor: colors.raised,
    justifyContent: "center",
  },
  dots: {
    position: "absolute",
    left: 16,
    right: 16,
    top: 8,
    height: 12,
    justifyContent: "space-between",
  },
  dotRow: { flexDirection: "row", justifyContent: "space-between" },
  dot: { width: 2.4, height: 2.4, borderRadius: 1.2, backgroundColor: "rgba(255,255,255,0.17)" },
  dotOn: { backgroundColor: "#EEEEF3" },
  thumb: {
    position: "absolute",
    top: 4,
    width: 9,
    height: 20,
    borderRadius: 5,
    backgroundColor: "#F6F6F8",
  },
  val: { minWidth: 44, textAlign: "right", color: "#F5F5F7", fontFamily: fonts.pixel, fontSize: 18, letterSpacing: -0.4 },
  suffix: { fontFamily: fonts.sans, fontSize: 11, color: "#8B8E98" },
  marks: { flexDirection: "row", justifyContent: "space-between", paddingRight: 58 },
  mark: { color: "#6B6E76", fontSize: 11, fontFamily: fonts.sans },
});
