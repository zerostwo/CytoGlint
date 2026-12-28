import { logicleScale } from "./axis-preview.ts";
import type { AxisRanges, PlotData, PlotLogicleEdit, PlotState } from "./types";

type Axis = "x" | "y";
// Kept on the transform intent until the gate-change confirmation is complete.
// Only splitAxisReset produces the wire arguments for the existing command.
export type AxisResetEdit = PlotLogicleEdit & { resetRanges?: AxisRanges };

function complete(plot?: PlotState, data?: PlotData | null): data is PlotData & { indices: number[] } {
  return (
    !!plot &&
    plot.kind !== "histogram" &&
    plot.kind !== "spectrum" &&
    !!data &&
    data.available !== false &&
    !data.bounds_is_preview &&
    !data.histogram &&
    (!data.plot_id || data.plot_id === plot.id) &&
    Number.isSafeInteger(data.population_total) &&
    (data.full_population_total ?? data.population_total) === data.shown &&
    data.population_total === data.shown &&
    data.points.length === data.shown &&
    data.indices?.length === data.shown
  );
}

export function resetHint(zh: boolean, plot?: PlotState, data?: PlotData | null) {
  return complete(plot, data)
    ? zh
      ? "按当前群体重算零以下范围和轴下限"
      : "Recalculate Below Zero Value and axis minimum for this population"
    : zh
      ? "按当前群体重算零以下范围，自动调整本轴两端"
      : "Recalculate Below Zero Value and refit both ends of this axis";
}

function roundEven(value: number) {
  const low = Math.floor(value);
  return value - low === 0.5 && low % 2 === 0 ? low : Math.round(value);
}

// Mirror source_negative_axis_min / round_below in auto_gate_histogram.rs.
// The final fitted Below Zero Value can differ from this display minimum.
// Never infer a population tail from a sample, selected subset or bin centers.
function automaticRange(axis: Axis, plot: PlotState, data?: PlotData | null): [number, number] | null {
  const transform = plot.settings[`${axis}_transform`];
  if (transform.type !== "logicle" || !complete(plot, data)) return null;
  const coord = axis === "x" ? 0 : 1;
  const lo = plot.axis_ranges?.[axis]?.[0] ?? data.raw_bounds?.[2 * coord];
  const hi = plot.axis_ranges?.[axis]?.[1] ?? data.raw_bounds?.[2 * coord + 1];
  if (lo == null || hi == null || !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return null;
  const { inverse } = logicleScale(transform);
  const negatives: number[] = [];
  const total = data.sample_total ?? data.total;
  if (!Number.isSafeInteger(total) || total < data.shown) return null;
  for (let i = 0; i < data.shown; ++i) {
    const row = data.indices[i];
    if (!Number.isSafeInteger(row) || row < 0 || row >= total || (i && row <= data.indices[i - 1]))
      return null;
    const raw = Math.fround(inverse(data.points[i][coord]));
    if (!Number.isFinite(raw)) return null;
    if (raw < 0) negatives.push(raw);
  }
  negatives.sort((a, b) => a - b);
  const rank = Math.max(Math.floor(0.05 * negatives.length), Math.floor(0.0002 * data.shown));
  const value = 2 * (negatives[rank] ?? 0);
  const step = value === 0 ? 1 : 10 ** roundEven(Math.log10(-value * (value > -100 ? 0.1 : 0.01)));
  const min = (step < 10 ? roundEven(value) : roundEven(roundEven(value / step) * step)) || 0;
  // bivariate_view::auto_below_zero_axis preserves the upper endpoint and
  // retains the old interval when the requested minimum would cross it.
  return min >= hi ? [lo, hi] : [min, Math.max(hi, min + 1)];
}

export function automaticLogicle(axis: Axis, plot?: PlotState, data?: PlotData | null): AxisResetEdit {
  const edit: AxisResetEdit = { axis, mode: "automatic" };
  if (
    plot?.settings[`${axis}_transform`].type === "logicle" &&
    plot.kind !== "spectrum" &&
    !(plot.kind === "histogram" && axis === "y")
  ) {
    // A null target asks the engine to refit from the full population. Under
    // no circumstances should a sampled projection be saved as a fixed bound.
    edit.resetRanges = {
      x: plot.axis_ranges?.x ?? null,
      y: plot.axis_ranges?.y ?? null,
      [axis]: automaticRange(axis, plot, data),
    };
  }
  return edit;
}

export function splitAxisReset(edit?: AxisResetEdit, ranges?: AxisRanges, display?: Partial<AxisRanges>) {
  if (edit?.mode !== "automatic" || !edit.resetRanges) return { logicle: edit, axis_ranges: ranges };
  return {
    logicle: { axis: edit.axis, mode: "automatic" as const },
    axis_ranges: ranges ?? (display ? undefined : edit.resetRanges),
  };
}
