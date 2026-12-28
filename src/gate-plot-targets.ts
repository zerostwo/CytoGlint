import { allPopulationTargets, gateBlockLabel, gateTargets } from "./gate-transfer.ts";
import { plotChannelLabel } from "./axis-channel.ts";
import type { Gate, PlotState, Sample } from "./types";

// Use the same worksheet order and eligibility for both ways into Gating.
// Number before skipping blocked rows, so identical plots keep their places.
export function gatePlotTargets(
  sample: Sample, gate: Gate, channels: Sample["channels"], zh: boolean, t: (key: string) => string,
) {
  const names = new Map(sample.gates.map(g => [g.id, g.name]));
  const labels = new Map<number, string>();
  function axis(i: number) {
    if (!labels.has(i)) labels.set(i, plotChannelLabel(channels, i));
    return labels.get(i);
  }
  return gateTargets(sample, gate).map((target, index) => {
    const { plot, blocked } = target;
    const label = ["#" + (index + 1), plot.name].filter(Boolean).join(" · ");
    const axes = (plot.kind === "histogram" ? [plot.settings.x] : [plot.settings.x, plot.settings.y])
      .map(axis).join(" × ");
    const kind = t("plots.kind." + plot.kind);
    const population = plot.population_gate_id ? names.get(plot.population_gate_id) ?? "—" : t("app.allEvents");
    const note = blocked ? gateBlockLabel(blocked, zh)
      : plot.visible === false ? zh ? "已最小化" : "Minimized" : "";
    const detail = [kind, population, axes].filter(Boolean).join(" · ");
    return { ...target, label, axes, kind, population, note, detail,
      title: [label, detail, note].filter(Boolean).join(" · ") };
  });
}

// The individual command can open an editor for a fitted plot. Batch edits
// instead require ordinary plots and must preserve parent-bound overlays.
export function gateBatchTargets(
  sample: Sample, gate: Gate, isFit: (id: string) => boolean, hasOverlay: (plot: PlotState) => boolean, zh: boolean,
) {
  const plan = allPopulationTargets(sample, gate.id, isFit, hasOverlay);
  const allowed = new Set(plan?.ids);
  const exclusions = new Map<string, string>();
  const following: string[] = [];
  for (const {plot, blocked, following: after} of gateTargets(sample, gate)) {
    if (blocked) continue;
    if (allowed.has(plot.id)) {
      if (after) following.push(plot.id);
    } else {
      const reason = !plan ? zh ? "无法批量应用" : "Batch unavailable"
        : isFit(plot.id) ? zh ? "拟合图" : "Fit"
        : hasOverlay(plot) ? zh ? "叠加图" : "Overlay"
        : zh ? "门依赖此图" : "Gate dependency";
      exclusions.set(plot.id, reason);
    }
  }
  return { exclusions, following, label: zh ? "所有后续图" : "All following plots" };
}

export type GateBatch = ReturnType<typeof gateBatchTargets> & { apply: () => void };
