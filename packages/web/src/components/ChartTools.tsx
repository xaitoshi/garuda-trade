import { useEffect, useRef, useState, type ReactNode } from "react";
import { CHART_TYPES, DRAW_TOOLS, INDICATORS, setChartType, setDrawing, setFull, setMagnet, toggleIndicator, useChartTools, useHoverBar, type ChartType, type DrawTool } from "../lib/chartTools";
import type { Candle } from "../lib/types";

const ICON: Record<DrawTool, ReactNode> = {
  segment: <><path d="M5.5 14.5l9-9" /><circle cx="4.5" cy="15.5" r="1.6" /><circle cx="15.5" cy="4.5" r="1.6" /></>,
  rayLine: <><path d="M5.6 14.4L18 2" /><circle cx="4.5" cy="15.5" r="1.6" /><circle cx="10.5" cy="9.5" r="1.6" fill="currentColor" /></>,
  horizontalStraightLine: <><path d="M1.5 10h6M12.5 10h6" /><circle cx="10" cy="10" r="1.6" /></>,
  verticalStraightLine: <><path d="M10 1.5v6M10 12.5v6" /><circle cx="10" cy="10" r="1.6" /></>,
  parallelStraightLine: <path d="M2 12L13 2M7 18L18 8" />,
  fibonacciLine: <path d="M2 3.5h16M2 8h16M2 12h16M2 16.5h16" />,
  rectangle: <rect x="3" y="5" width="14" height="10" rx="1" />,
  brush: <path d="M3 15c3 1 3-4 6-4s1 4 4 3 2-6 4-9" />,
};
const TYPE_ICON: Record<ChartType, ReactNode> = {
  candle_solid: <><path d="M6 2v3M6 13v4M14 4v3M14 14v3" /><rect x="3.5" y="5" width="5" height="8" rx=".6" fill="currentColor" /><rect x="11.5" y="7" width="5" height="7" rx=".6" fill="currentColor" /></>,
  candle_up_stroke: <><path d="M6 2v3M6 13v4M14 4v3M14 14v3" /><rect x="3.5" y="5" width="5" height="8" rx=".6" /><rect x="11.5" y="7" width="5" height="7" rx=".6" fill="currentColor" /></>,
  ohlc: <path d="M6 3v13M3 6h3M6 13h3M14 4v13M11 14h3M14 7h3" />,
  area: <path d="M2 14l5-6 4 3 7-8" />,
};
const Svg = ({ children }: { children: ReactNode }) => (
  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);

/** Drawing tools beside the chart. A second click on the active tool puts it away. */
export function ChartRail({ tool, onTool, selected, any, onDelete, onClear }: { tool: DrawTool | null; onTool: (t: DrawTool | null) => void; selected: boolean; any: boolean; onDelete: () => void; onClear: () => void }) {
  const { magnet } = useChartTools();
  return (
    <div className="ch-rail" role="toolbar" aria-label="Drawing tools" data-testid="chart-rail">
      {DRAW_TOOLS.map((x) => (
        <button key={x.id} type="button" className={tool === x.id ? "on" : ""} aria-pressed={tool === x.id} aria-label={x.label} title={x.label} data-testid={`draw-${x.id}`} onClick={() => onTool(tool === x.id ? null : x.id)}>
          <Svg>{ICON[x.id]}</Svg>
        </button>
      ))}
      <button type="button" className={magnet ? "on" : ""} aria-pressed={magnet} aria-label="Magnet" title="Magnet: points stick to the open, high, low or close" data-testid="draw-magnet" onClick={() => setMagnet(!magnet)}>
        <Svg><path d="M4 3v7a6 6 0 0 0 12 0V3h-4v7a2 2 0 0 1-4 0V3zM4 6.500h4M12 6.500h4" /></Svg>
      </button>
      <button type="button" className="ch-rail-del" disabled={!any} aria-label={selected ? "Delete the selected drawing" : "Delete all drawings"} title={selected ? "Delete the selected drawing" : "Delete all drawings"} data-testid="draw-delete" onClick={selected ? onDelete : onClear}>
        <Svg><path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.7 11h7.600l.7-11M8.5 8.5v5M11.5 8.5v5" /></Svg>
      </button>
    </div>
  );
}

/** Chart type, indicators and full screen in the time frame row, and "Draw" on a phone. */
export function ChartMenu({ canFill = true }: { canFill?: boolean }) {
  const { indicators, drawing, type, full } = useChartTools();
  const [open, setOpen] = useState<"type" | "indicators" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(null); } };
    document.addEventListener("pointerdown", off);
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc, true); };
  }, [open]);
  return (
    <div className="ch-menu" ref={box}>
      <button type="button" aria-haspopup="true" aria-expanded={open === "type"} aria-label="Chart type" title="Chart type" data-testid="chart-type" onClick={() => setOpen((v) => (v === "type" ? null : "type"))}>
        <Svg>{TYPE_ICON[type]}</Svg>
      </button>
      <button type="button" aria-haspopup="true" aria-expanded={open === "indicators"} aria-label="Indicators" title="Indicators" data-testid="chart-indicators" onClick={() => setOpen((v) => (v === "indicators" ? null : "indicators"))}>
        <Svg><path d="M2 15l4.5-6 3.5 3 4-7 4 4" /></Svg><span>Indicators</span>
      </button>
      <button type="button" className={`ch-draw${drawing ? " on" : ""}`} aria-pressed={drawing} aria-label="Drawing tools" title="Drawing tools" data-testid="chart-draw" onClick={() => setDrawing(!drawing)}>
        <Svg><path d="M4 16l1-4L14 3l3 3-9 9-4 1z" /></Svg>
      </button>
      {canFill && (
        <button type="button" className={`ch-full${full ? " on" : ""}`} aria-pressed={full} aria-label={full ? "Leave full screen" : "Full screen"} title={full ? "Leave full screen (Esc)" : "Full screen"} data-testid="chart-full" onClick={() => setFull(!full)}>
          <Svg>{full ? <path d="M8 3v5H3M12 3v5h5M8 17v-5H3M12 17v-5h5" /> : <path d="M3 8V3h5M17 8V3h-5M3 12v5h5M17 12v5h-5" />}</Svg>
        </button>
      )}
      {open === "type" && (
        <div className="ch-pop" role="group" aria-label="Chart type" data-testid="chart-type-menu">
          {CHART_TYPES.map((x) => (
            <button key={x.id} type="button" className={x.id === type ? "on" : ""} aria-pressed={x.id === type} data-testid={`chart-type-${x.id}`} onClick={() => { setChartType(x.id); setOpen(null); }}><Svg>{TYPE_ICON[x.id]}</Svg><span>{x.label}</span></button>
          ))}
        </div>
      )}
      {open === "indicators" && (
        <div className="ch-pop" role="group" aria-label="Indicators" data-testid="chart-indicators-menu">
          {INDICATORS.map((x) => (
            <label key={x.id}><input type="checkbox" checked={indicators.includes(x.id)} onChange={() => toggleIndicator(x.id)} data-testid={`indicator-${x.id}`} /><span>{x.label}</span></label>
          ))}
        </div>
      )}
    </div>
  );
}

const shortVolume = (v: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v);

/** Prices of the bar under the crosshair, or of the newest bar. The change is against the close before it. */
export function BarLegend({ bars, fmt }: { bars: Candle[]; fmt: (p: number) => string }) {
  const hover = useHoverBar();
  const last = bars[bars.length - 1];
  const at = hover && last && hover.bar.timestamp < last.time ? hover.bar : last;
  const before = at !== last ? hover?.prevClose : bars[bars.length - 2]?.close;
  const pct = at && before ? ((at.close - before) / before) * 100 : undefined;
  return (
    <div className="ohlc" data-testid="chart-legend">
      {at && (
        <>
          <span>O <b>{fmt(at.open)}</b></span><span>H <b>{fmt(at.high)}</b></span><span>L <b>{fmt(at.low)}</b></span><span>C <b>{fmt(at.close)}</b></span>
          {pct !== undefined && <span className={pct < 0 ? "dn" : "up"}>{pct < 0 ? "" : "+"}{pct.toFixed(2)}%</span>}
          {at.volume ? <span className="ohlc-vol">Vol <b>{shortVolume(at.volume)}</b></span> : null}
        </>
      )}
    </div>
  );
}
