import { useMemo, useState } from "react";
import { LayoutChangeEvent, StyleSheet, View } from "react-native";
import Svg, { Line, Path, Rect } from "react-native-svg";
import type { Candle } from "../lib/types";
import { colors } from "../lib/theme";

export function PriceChart({
  candles,
  mode = "candles",
  height = 220,
}: {
  candles: Candle[];
  mode?: "candles" | "spark";
  height?: number;
}) {
  const [width, setWidth] = useState(320);
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.max(1, e.nativeEvent.layout.width));

  const geom = useMemo(() => {
    if (!candles.length) return null;
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const max = Math.max(...highs);
    const min = Math.min(...lows);
    const span = Math.max(max - min, max * 0.001, 1e-9);
    const pad = 8;
    const innerH = height - pad * 2;
    const y = (price: number) => pad + ((max - price) / span) * innerH;
    return { max, min, y, pad, innerH };
  }, [candles, height]);

  return (
    <View onLayout={onLayout} style={[styles.wrap, { height }]}>
      {geom && candles.length > 0 ? (
        <Svg width={width} height={height}>
          {[0.25, 0.5, 0.75].map((f) => (
            <Line
              key={f}
              x1={0}
              x2={width}
              y1={geom.pad + geom.innerH * f}
              y2={geom.pad + geom.innerH * f}
              stroke={colors.hairline}
              strokeWidth={1}
            />
          ))}
          {mode === "spark" ? (
            <Path
              d={candles
                .map((c, i) => {
                  const x = (i / Math.max(1, candles.length - 1)) * width;
                  return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${geom.y(c.close).toFixed(1)}`;
                })
                .join(" ")}
              stroke={candles[candles.length - 1]!.close >= candles[0]!.open ? colors.profit : colors.loss}
              strokeWidth={2}
              fill="none"
            />
          ) : (
            candles.map((c, i) => {
              const slot = width / candles.length;
              const x = i * slot + slot / 2;
              const up = c.close >= c.open;
              const color = up ? colors.profit : colors.loss;
              const bodyTop = geom.y(Math.max(c.open, c.close));
              const bodyBot = geom.y(Math.min(c.open, c.close));
              const bodyH = Math.max(1, bodyBot - bodyTop);
              const w = Math.max(1.5, slot * 0.6);
              return (
                <ReactCandle
                  key={c.time}
                  x={x}
                  wickTop={geom.y(c.high)}
                  wickBot={geom.y(c.low)}
                  bodyTop={bodyTop}
                  bodyH={bodyH}
                  w={w}
                  color={color}
                />
              );
            })
          )}
        </Svg>
      ) : null}
    </View>
  );
}

function ReactCandle({
  x,
  wickTop,
  wickBot,
  bodyTop,
  bodyH,
  w,
  color,
}: {
  x: number;
  wickTop: number;
  wickBot: number;
  bodyTop: number;
  bodyH: number;
  w: number;
  color: string;
}) {
  return (
    <>
      <Line x1={x} x2={x} y1={wickTop} y2={wickBot} stroke={color} strokeWidth={1} />
      <Rect x={x - w / 2} y={bodyTop} width={w} height={bodyH} fill={color} />
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { width: "100%", backgroundColor: colors.bgDeep, borderRadius: 12, overflow: "hidden" },
});
