import { gateInk, type GateStyle } from "./gate-appearance.ts";
import type { LabelOffsets } from "./gate-labels";
import { labelKey } from "./plot-archive.ts";
import { copyGraphic } from "./plot-format-graphics.ts";
import { applyPlotFormat, sameDefaults } from "./plot-format-targets.ts";
import type { PlotFormat } from "./plot-format";
import type { PlotAppearance } from "./style-archive";
import type { TemplatePlan } from "./template-file";
import type { PlotState, Sample, Workspace } from "./types";

export type AnalysisCopy = {
  source: Sample;
  targets: { sample: Sample; gates: Map<string, string>; plots: Map<string, PlotState> }[];
};

// Mode::Replace clones both entire vectors in storage order. Mode::Append
// appends gates in storage order, but plots in display order (including hidden
// plots). Bind only the new IDs in the successful response. No name matching.
export function analysisIds(next: Workspace, from: string, ids: string[], append = false): AnalysisCopy {
  const samples = new Map(next.samples.map(s => [s.id, s]));
  const source = samples.get(from)!;
  const ordered = append ? [...source.plots].sort((a, b) => a.order - b.order) : source.plots;
  const targets = ids.map(id => {
    const sample = samples.get(id)!;
    const g0 = sample.gates.length - source.gates.length;
    const p0 = sample.plots.length - ordered.length;
    const gates = new Map(source.gates.map((g, i) => [g.id, sample.gates[g0 + i].id]));
    const plots = new Map(ordered.map((plot, i) => [plot.id, sample.plots[p0 + i]]));
    return { sample, gates, plots };
  });
  return { source, targets };
}

// Carry the source of a whole-sample template through the existing run()
// contract without persisting a command or changing the engine's response.
const transfers = new WeakMap<Workspace, AnalysisCopy>();
export async function applyWithPresentation(
  applied: Promise<Workspace>, from: string | undefined, plan: Pick<TemplatePlan, "mode" | "targets">,
) {
  const next = await applied;
  if (from && (plan.mode === "append" || plan.mode === "replace"))
    transfers.set(next, analysisIds(next, from, plan.targets, plan.mode === "append"));
  return next;
}
export function takePresentationCopy(next: Workspace) {
  const copy = transfers.get(next);
  transfers.delete(next);
  return copy;
}

// Keep previous IDs in memory for undo/redo. Archives include only live IDs.
export function copyGateStyles(
  old: Map<string, Map<string, GateStyle>>, { source, targets }: AnalysisCopy,
  nativeInk: (id: string) => string | undefined,
) {
  const styles = new Map(old);
  const original = old.get(source.id);
  for (const { sample, gates } of targets) {
    const copy = new Map(old.get(sample.id));
    for (const [from, to] of gates) {
      const style = { ...original?.get(from) };
      if (!style.color && !style.blackOnCreate)
        style.paletteColor ??= nativeInk(from) ?? gateInk(from);
      copy.set(to, style);
    }
    styles.set(sample.id, copy);
  }
  return styles;
}

export function copyGateOrders(old: Map<string, string[]>, { source, targets }: AnalysisCopy) {
  const order = old.get(source.id);
  if (!order?.length) return old;
  const orders = new Map(old);
  for (const { sample, gates } of targets) {
    const ids = order.flatMap(id => gates.get(id) ?? []);
    orders.set(sample.id, [...ids, ...(old.get(sample.id) ?? [])]);
  }
  return orders;
}

export function copyGateFormats(
  old: Map<string, PlotAppearance>, { source, targets }: AnalysisCopy, base: PlotFormat,
) {
  if (!old.size) return old;
  const custom = new Map(old);
  source.plots.forEach(plot => {
    const value = old.get(plot.id)?.format;
    if (!value) return;
    const gates = copyGraphic(copyGraphic(base, value, "gates"), value, "values");
    const format = applyPlotFormat(gates, { value, object: "gateLabel", targets: new Set() });
    if (sameDefaults(format, base)) return;
    for (const { plots } of targets) custom.set(plots.get(plot.id)!.id, { format });
  });
  return custom;
}

export function copyLabelOffsets(
  old: Map<string, LabelOffsets>, { source, targets }: AnalysisCopy, well?: string,
) {
  if (!old.size) return old;
  const offsets = new Map(old);
  source.plots.forEach(plot => {
    const original = old.get(labelKey(well, source, plot));
    if (!original?.size) return;
    for (const { sample, gates, plots } of targets) {
      const copy = new Map<string, [number, number]>();
      for (const [id, [x, y]] of original) {
        const to = gates.get(id);
        if (to) copy.set(to, [x, y]);
      }
      if (copy.size) offsets.set(labelKey(well, sample, plots.get(plot.id)!), copy);
    }
  });
  return offsets;
}
