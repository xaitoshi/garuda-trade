import { CHART_THEMES, setChartTheme, useChartTheme } from "../lib/chartTheme";

/** Segmented Default | Dotted | ASCII control. Writes the shared chart-theme store. */
export function ChartStyleToggle({ compact = false }: { compact?: boolean }) {
  const theme = useChartTheme();
  return (
    <div className={`chart-style${compact ? " compact" : ""}`} role="radiogroup" aria-label="Chart style" data-testid="chart-style">
      {CHART_THEMES.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={theme === id}
          className={theme === id ? "on" : ""}
          data-testid={`chart-style-${id}`}
          onClick={() => setChartTheme(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
