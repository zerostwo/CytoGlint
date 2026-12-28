import { axisMultiplier } from "./axis-ticks.ts";
import { belowZeroSource, logicleScale, maxBelowZero } from "./axis-preview.ts";
import { automaticLogicle } from "./axis-reset.ts";
import type { AxisRanges, PlotData, PlotLogicleEdit, PlotState } from "./types";

type Axis = keyof AxisRanges;
type Pair = [number, number];
export type AxisDraft = {
  raw: Pair;
  text: [string, string];
  unit: "raw" | "scaled";
  mode: "auto" | "manual" | "full";
  factor: number | "log";
  caption: string;
};

// Keep the raw pair alongside the text. Toggling units and typing in just
// one box must never round-trip its neighbor through a decimal or a logarithm.
export function startLimits(plot: PlotState, axis: Axis, bounds?: PlotData["raw_bounds"]): AxisDraft {
  const range = plot.axis_ranges?.[axis];
  const i = axis === "x" ? 0 : 2;
  const raw: Pair = range ?? [bounds?.[i] ?? NaN, bounds?.[i + 1] ?? NaN];
  const counts = axis === "y" && plot.kind === "histogram";
  const type = counts ? "linear" : plot.settings[axis === "x" ? "x_transform" : "y_transform"].type;
  const unit =
    type === "log10" ? { factor: "log" as const, caption: "10ˣ" } : axisMultiplier(raw, type === "linear" || type === "asinh");
  return {
    ...unit,
    raw,
    mode: range ? "manual" : "auto",
    text: [rawText(raw[0]), rawText(raw[1])],
    unit: "raw",
  };
}

const rawText = (n: number) => (Number.isFinite(n) ? String(n) : "");

export function switchUnits(draft: AxisDraft, unit: AxisDraft["unit"]): AxisDraft {
  if (!draft.caption || unit === draft.unit) return draft;
  const present = (n: number) =>
    rawText(unit === "raw" ? n : draft.factor === "log" ? Math.log10(n) : n / draft.factor);
  return { ...draft, unit, text: [present(draft.raw[0]), present(draft.raw[1])] };
}

export function typeLimit(draft: AxisDraft, end: 0 | 1, value: string): AxisDraft {
  const n = value.trim() ? Number(value) : NaN;
  const next: AxisDraft = { ...draft, mode: "manual", raw: [...draft.raw], text: [...draft.text] };
  next.text[end] = value;
  next.raw[end] = draft.unit === "raw" ? n : draft.factor === "log" ? 10 ** n : n * draft.factor;
  return next;
}

export function fullLimits(draft: AxisDraft, upper: number): AxisDraft {
  const lower = draft.factor === "log" ? 1 : 0;
  return switchUnits(
    {
      ...draft,
      mode: "full",
      raw: [lower, upper],
      text: [String(lower), String(upper)],
      unit: "raw",
    },
    draft.unit,
  );
}

// The data engine validates the transformed interval as well as raw units.
// In particular, histogram counts have no fluorescence transform, and the
// left edge of a Log axis must be positive even when its exponent is zero.
export function rangeProblem(plot: PlotState, axis: Axis, [lo, hi]: Pair) {
  const valid = (a: number, b: number) => a < b && Number.isFinite(b - a);
  if (!valid(lo, hi)) return "limits";
  if (axis === "y" && plot.kind === "histogram") return lo < 0 ? "counts" : undefined;
  const t = plot.settings[axis === "x" ? "x_transform" : "y_transform"];
  if (t.type === "log10" && lo <= 0) return "log";
  const forward =
    t.type === "logicle"
      ? logicleScale(t).forward
      : t.type === "log10"
        ? Math.log10
        : t.type === "asinh"
          ? (n: number) => Math.asinh(n / t.cofactor)
          : (n: number) => n;
  const a = forward(lo),
    b = forward(hi);
  if (!valid(a, b) || (plot.kind === "histogram" && (b - a) / 128 === 0)) return "limits";
}

export function limitHint(error: ReturnType<typeof rangeProblem>, zh: boolean) {
  if (error === "counts") return zh ? "计数不能为负" : "Counts cannot be negative";
  if (error === "log") return zh ? "对数轴的原始值须大于 0" : "Log scale requires positive raw values";
  if (error) return zh ? "请输入有效的最小值和更大的最大值" : "Enter a valid minimum and a larger maximum";
  return "";
}

// Keep a range-only edit local. Sending an unchanged transform would invoke
// scale synchronization. Conversely, resending untouched bounds on a Bi-only
// edit would change how the engine chooses the lower limit.
export function axisSubmission(
  plot: PlotState, axis: Axis, rows: Record<Axis, AxisDraft>,
  profile: boolean, below?: BelowDraft,
) {
  const ranges: AxisRanges = { x: plot.axis_ranges?.x ?? null, y: plot.axis_ranges?.y ?? null };
  let changed = false;
  for (const dir of ["x", "y"] as const) {
    if (dir === "y" && profile) continue;
    const row = rows[dir];
    const value = row.mode === "auto" ? null : row.raw;
    const issue = value && rangeProblem(plot, dir, value);
    if (issue) return {invalid:dir, issue} as const;
    if (rangeChanged(plot, dir, row)) changed = true;
    ranges[dir] = value;
  }
  let edit: PlotLogicleEdit | undefined;
  if (below && plot.settings[`${axis}_transform`].type === "logicle" &&
      !(axis === "y" && (profile || plot.kind === "histogram"))) {
    const magnitude = below.text.trim() === "" ? undefined : Number(below.text);
    if (below.badInput || (magnitude !== below.original &&
        (magnitude === undefined || !Number.isInteger(magnitude) || magnitude < 0 || magnitude > maxBelowZero))) {
      return {invalid:"bi"} as const;
    }
    if (magnitude !== undefined && magnitude !== below.original) edit = {axis, mode:"below_zero", magnitude};
  }
  return {ranges:changed ? ranges : undefined, edit} as const;
}

export type BelowDraft = {original?: number; text: string; badInput: boolean};

export function startBelow(plot: PlotState, axis: Axis, profile = false): BelowDraft | undefined {
  if (axis === "y" && (profile || plot.kind === "histogram")) return;
  const transform = plot.settings[`${axis}_transform`];
  if (transform.type !== "logicle") return;
  const original = belowZeroSource(transform, plot.logicle_settings?.[plot.settings[axis]])?.below_zero;
  // A custom T/W/M/A has a visual anchor, not a saved Below Zero Value.
  return { original, text: String(original ?? ""), badInput: false };
}

export function belowChanged(row?: BelowDraft) {
  return !!row && (row.badInput || (row.text.trim() ? Number(row.text) : undefined) !== row.original);
}

export function rangeChanged(plot: PlotState, axis: Axis, row: AxisDraft) {
  const previous = plot.axis_ranges?.[axis];
  const next = row.mode === "auto" ? null : row.raw;
  return previous?.[0] !== next?.[0] || previous?.[1] !== next?.[1];
}

// One command can carry both raw ranges and one Bi operation. An automatic
// fit owns its own minimum. Retain the other row if it was edited too.
export function resetSubmission(plot: PlotState, data: PlotData, axis: Axis, ranges?: AxisRanges) {
  const edit = automaticLogicle(axis, plot, data);
  return {
    edit,
    ranges: ranges && edit.resetRanges ? { ...ranges, [axis]: edit.resetRanges[axis] } : ranges,
  };
}

// Ranges and both Bi settings are one edit. Resolve automatic values only on
// submit, never while typing, and never from a downsampled population.
export function axisDialogPlan(
  plot: PlotState, rows: Record<Axis, AxisDraft>, profile: boolean,
  below: Record<Axis, BelowDraft | undefined>, resets: Partial<Record<Axis, boolean>>,
) {
  const plans = (["x","y"] as const).map(axis => {
    const auto = !!resets[axis] && !!below[axis] && !(axis === "y" && (profile || plot.kind === "histogram"));
    const plan = axisSubmission(plot,axis,rows,profile,auto ? undefined : below[axis]);
    return { axis, plan, auto };
  });
  const problem = plans.find(row => row.plan.invalid);
  const changes = plans.filter(row => row.auto || row.plan.edit);
  const ranges = plans[0].plan.ranges;
  return {
    invalid: problem?.plan.invalid,
    issue: problem?.plan.issue,
    invalidBi: problem?.plan.invalid === "bi" ? problem.axis : undefined,
    dirty: !!ranges || changes.length > 0,
    resolve(data: PlotData) {
      if (problem) return;
      let next = ranges;
      const edits = changes.map(({axis,auto,plan}): PlotLogicleEdit => {
        if (!auto) return plan.edit!;
        const reset = automaticLogicle(axis,plot,data);
        if (reset.resetRanges) next = { ...(next ?? reset.resetRanges), [axis]: reset.resetRanges[axis] };
        // resetRanges is a local hint. Keep it out of the engine payload.
        return { axis, mode: "automatic" };
      });
      if (edits.length === 2) {
        if (plot.settings.x === plot.settings.y) return;
        const pair: [PlotLogicleEdit,PlotLogicleEdit] = [edits[0],edits[1]];
        return { ranges:next, edit:{mode:"pair" as const, edits:pair} };
      }
      return {ranges:next,edit:edits[0]};
    },
  };
}
