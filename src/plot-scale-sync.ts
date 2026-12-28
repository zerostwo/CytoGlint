import { belowZeroSource } from "./axis-preview.ts";
import type { AxisRanges, PlotAxisChange, PlotSettings, PlotState, Sample } from "./types";
import { isGeometricGate } from "./types.ts";
import { transformMatches } from "./plot-math.ts";

export const syncScaleLabel = (zh: boolean) => zh ? "同步坐标轴" : "Synchronize plot scale";
export const syncScaleHint = (zh: boolean) => zh
  ? "在同一样本的其他图中同步所改通道的范围和变换，包括最小化的图"
  : "Match the edited channel’s range and scale in other plots of this sample, including minimized plots";

// Keep a local pan or range edit on the gate-preserving viewport path.
// The remote engine and the browser worker accept the same atomic linked edit.
export function scaleMode(linked: boolean | undefined, rangeOnly: boolean) {
  if (linked) return { synchronize_scale: true };
  if (rangeOnly) return { local_viewport: true };
  return linked === false ? { synchronize_scale: false } : {};
}

const axes = ["x", "y"] as const;
const sameBounds = (a?: number[] | null, b?: number[] | null) =>
  a?.[0] === b?.[0] && a?.[1] === b?.[1];

// Only a scale or parameter change can re-express a geometric gate. A range
// edit can do that on another plot if it currently uses a different scale.
export function gatesForScaleEdit(
  sample: Sample,
  plot: PlotState,
  next: PlotSettings,
  linked: boolean,
  raw?: AxisRanges,
  logicle?: PlotAxisChange,
  display?: Partial<AxisRanges>,
) {
  const retarget = plot.settings.x !== next.x || plot.settings.y !== next.y;
  const affected = new Set<string>();
  if (retarget) affected.add(plot.id);
  for (const axis of axes) {
    if (plot.kind === "histogram" && axis === "y") continue;
    const edit = logicle?.mode === "pair" ? logicle.edits.find(item=>item.axis===axis)
      : logicle?.axis === axis ? logicle : undefined;
    const channel = next[axis];
    const saved = plot.logicle_settings?.[channel];
    const restored = edit?.mode === "restore" && !retarget && !saved?.expired ? saved?.transform : undefined;
    const transform = restored ?? next[`${axis}_transform`];
    const source = edit && belowZeroSource(plot.settings[`${axis}_transform`], saved);
    // For the same detector 0 and 1 have identical Logicle width. The
    // stored magnitude still propagates, even when no gate needs moving.
    const sameWidth = edit?.mode === "below_zero" && source &&
      sample.channels[channel]?.range === source.range &&
      Math.max(1, source.below_zero) === Math.max(1, edit.magnitude);
    const unresolved = !!edit && !sameWidth && !restored;
    const changed = unresolved || !transformMatches(transform, plot.settings[`${axis}_transform`]);
    if (changed) affected.add(plot.id);
    if (retarget || !linked) continue;
    if (sample.channels[next[axis]]?.name.toLowerCase() === "time" && transform.type !== "linear") continue;
    if (!edit && !changed && !display?.[axis] && (!raw || sameBounds(raw[axis], plot.axis_ranges?.[axis]))) continue;
    for (const other of sample.plots) {
      if (other.id === plot.id || other.kind === "spectrum") continue;
      for (const target of axes) {
        if (other.kind === "histogram" && target === "y") continue;
        if (other.settings[target] !== next[axis]) continue;
        // An automatic Bi fit is resolved from all events by the engine.
        if (unresolved || !transformMatches(transform, other.settings[`${target}_transform`])) {
          affected.add(other.id);
        }
      }
    }
  }
  return sample.gates.filter(g => isGeometricGate(g) && g.dynamic_axes !== false && g.owner_plot_id && affected.has(g.owner_plot_id));
}
