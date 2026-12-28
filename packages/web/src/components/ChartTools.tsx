import { useEffect, useRef, useState, type ReactNode } from "react";
import { DRAW_TOOLS, INDICATORS, setDrawing, toggleIndicator, useChartTools, type DrawTool } from "../lib/chartTools";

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
const Svg = ({ children }: { children: ReactNode }) => (
  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);

/** Drawing tools beside the chart. A second click on the active tool puts it away. */
export function ChartRail({ tool, onTool, selected, any, onDelete, onClear }: { tool: DrawTool | null; onTool: (t: DrawTool | null) => void; selected: boolean; any: boolean; onDelete: () => void; onClear: () => void }) {
  return (
    <div className="ch-rail" role="toolbar" aria-label="Drawing tools" data-testid="chart-rail">
      {DRAW_TOOLS.map((x) => (
        <button key={x.id} type="button" className={tool === x.id ? "on" : ""} aria-pressed={tool === x.id} aria-label={x.label} title={x.label} data-testid={`draw-${x.id}`} onClick={() => onTool(tool === x.id ? null : x.id)}>
          <Svg>{ICON[x.id]}</Svg>
        </button>
      ))}
      <button type="button" className="ch-rail-del" disabled={!any} aria-label={selected ? "Delete the selected drawing" : "Delete all drawings"} title={selected ? "Delete the selected drawing" : "Delete all drawings"} data-testid="draw-delete" onClick={selected ? onDelete : onClear}>
        <Svg><path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.7 11h7.600l.7-11M8.5 8.5v5M11.5 8.5v5" /></Svg>
      </button>
    </div>
  );
}

/** "Indicators" in the time frame row, and "Draw" on a phone. */
export function ChartMenu() {
  const { indicators, drawing } = useChartTools();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", off);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="ch-menu" ref={box}>
      <button type="button" aria-haspopup="true" aria-expanded={open} aria-label="Indicators" title="Indicators" data-testid="chart-indicators" onClick={() => setOpen((v) => !v)}>
        <Svg><path d="M2 15l4.5-6 3.5 3 4-7 4 4" /></Svg><span>Indicators</span>
      </button>
      <button type="button" className={`ch-draw${drawing ? " on" : ""}`} aria-pressed={drawing} aria-label="Drawing tools" title="Drawing tools" data-testid="chart-draw" onClick={() => setDrawing(!drawing)}>
        <Svg><path d="M4 16l1-4L14 3l3 3-9 9-4 1z" /></Svg>
      </button>
      {open && (
        <div className="ch-pop" role="group" aria-label="Indicators" data-testid="chart-indicators-menu">
          {INDICATORS.map((x) => (
            <label key={x.id}><input type="checkbox" checked={indicators.includes(x.id)} onChange={() => toggleIndicator(x.id)} data-testid={`indicator-${x.id}`} /><span>{x.label}</span></label>
          ))}
        </div>
      )}
    </div>
  );
}
