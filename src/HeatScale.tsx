import type { Label } from "./batch-data";
import type { HeatOptions, heatSeries } from "./heat-map";
import { heatTicks } from "./heat-plate";

// SVG primitives also survive serialization to the clipboard and image files.
export default function HeatScale({
  x,
  span,
  cfg,
  series,
  fmt,
  l,
}: {
  x: number;
  span: number;
  cfg: HeatOptions;
  series: ReturnType<typeof heatSeries>;
  fmt: (n: number | null, c: HeatOptions) => string;
  l: Label;
}) {
  if (series.invalid || !series.valid)
    return (
      <text x={x} y="19" fill="#647b8f">
        {series.invalid ? l("Invalid scale", "色阶无效") : l("No values", "暂无数值")}
      </text>
    );
  const threshold = cfg.mode === "threshold";
  const equal = series.low === series.high;
  const ticks = heatTicks(series, cfg, fmt, span);
  return (
    <>
      {Array.from({ length: 60 }, (_, k) => (
        <rect
          key={k}
          shapeRendering="crispEdges"
          x={x + (k * span) / 60}
          y="2"
          width={span / 60 + 0.2}
          height="11"
          fill={series.shade(threshold ? Number(k >= 30) : equal ? 0.5 : k / 59).fill}
        />
      ))}
      {!equal && !threshold && Array.from({ length: 19 }, (_, i) => {
        const pos = (i + 1) / 20;
        const left = x + span * pos;
        return <line key={i} x1={left} x2={left} y1="13"
          y2={ticks.some(t => t.pos === pos) ? 18 : 15} stroke="#71899d" strokeWidth="0.75" />;
      })}
      {ticks.map(({ pos, text, value }) => (
        <text
          key={pos}
          x={x + span * pos}
          y="29"
          textAnchor={pos === 0 ? "start" : pos === 1 ? "end" : "middle"}
          data-heat-tick={value}
          textLength={ticks.length === 2 && text.length * 8 > span / 2 - 4 ? span / 2 - 4 : undefined}
          lengthAdjust="spacingAndGlyphs"
        >
          {text}
          <title>{String(value)}</title>
        </text>
      ))}
    </>
  );
}
