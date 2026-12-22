import { useMemo, useState } from "react";
import { LayoutChangeEvent, StyleSheet, Text, View } from "react-native";
import Svg, { G, Line, Path, Rect } from "react-native-svg";
import { px } from "../lib/format";
import { colors, fonts } from "../lib/theme";
import type { Candle } from "../lib/types";

export function PriceChart({
  candles,
  mode = "candles",
  height = 220,
  mark,
  symbol,
  loading,
}: {
  candles: Candle[];
  mode?: "candles" | "spark";
  height?: number;
  mark?: number;
  symbol?: string;
  loading?: boolean;
}) {
  const [width, setWidth] = useState(358);
  const onLayout = (e: LayoutChangeEvent) => {
    const next = Math.max(1, Math.round(e.nativeEvent.layout.width));
    if (next !== width) setWidth(next);
  };

  const geom = useMemo(() => {
    if (!candles.length) return null;
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const max = Math.max(...highs, mark ?? -Infinity);
    const min = Math.min(...lows, mark ?? Infinity);
    const span = Math.max(max - min, Math.abs(max) * 0.001, 1e-9);
    const padX = 8;
    const padY = 18;
    const innerH = height - padY * 2;
    const innerW = Math.max(1, width - padX * 2);
    const y = (price: number) => padY + ((max - price) / span) * innerH;
    return { max, min, y, padX, padY, innerH, innerW };
  }, [candles, height, mark, width]);

  const last = candles[candles.length - 1];
  const tag = mark ?? last?.close;

  return (
    <View onLayout={onLayout} style={[styles.wrap, { height }]}>
      {geom && candles.length > 0 ? (
        <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          {[0.2, 0.4, 0.6, 0.8].map((f) => (
            <Line
              key={`h${f}`}
              x1={0}
              x2={width}
              y1={geom.padY + geom.innerH * f}
              y2={geom.padY + geom.innerH * f}
              stroke="#ffffff14"
              strokeWidth={1}
              strokeDasharray="2 6"
            />
          ))}
          {mode === "spark" ? (
            <Path
              d={candles
                .map((c, i) => {
                  const x = geom.padX + (i / Math.max(1, candles.length - 1)) * geom.innerW;
                  return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${geom.y(c.close).toFixed(1)}`;
                })
                .join(" ")}
              stroke={candles[candles.length - 1]!.close >= candles[0]!.open ? colors.profit : colors.loss}
              strokeWidth={2}
              fill="none"
            />
          ) : (
            candles.map((c, i) => {
              const slot = geom.innerW / candles.length;
              const x = geom.padX + i * slot + slot / 2;
              const up = c.close >= c.open;
              const color = up ? colors.profit : colors.loss;
              const bodyTop = geom.y(Math.max(c.open, c.close));
              const bodyBot = geom.y(Math.min(c.open, c.close));
              const bodyH = Math.max(1.5, bodyBot - bodyTop);
              const w = Math.max(2, slot * 0.58);
              return (
                <G key={`${c.time}-${i}`}>
                  <Line x1={x} x2={x} y1={geom.y(c.high)} y2={geom.y(c.low)} stroke={color} strokeWidth={1} />
                  <Rect x={x - w / 2} y={bodyTop} width={w} height={bodyH} fill={color} />
                </G>
              );
            })
          )}
          {tag !== undefined ? (
            <Line
              x1={0}
              x2={width}
              y1={geom.y(tag)}
              y2={geom.y(tag)}
              stroke={colors.bone}
              strokeWidth={1}
              strokeDasharray="4 4"
              opacity={0.55}
            />
          ) : null}
        </Svg>
      ) : (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>{loading ? "LOADING CANDLES" : "WAITING FOR BOOK"}</Text>
        </View>
      )}
      {tag !== undefined ? (
        <View style={[styles.tag, { top: Math.max(6, (geom?.y(tag) ?? 20) - 12) }]}>
          <Text style={styles.tagText}>{px(tag, symbol)}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: "100%", backgroundColor: "#000", borderRadius: 10, overflow: "hidden" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center" },
  emptyText: { color: colors.mute, fontFamily: fonts.pixel, fontSize: 13, letterSpacing: 1 },
  tag: {
    position: "absolute",
    right: 8,
    backgroundColor: "#000",
    borderWidth: 1,
    borderColor: colors.hairlineStrong,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  tagText: { color: colors.bone, fontFamily: fonts.pixel, fontSize: 12 },
});
