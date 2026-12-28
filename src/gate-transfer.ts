import {
  isGeometricGate,
  type Gate,
  type GateInput,
  type GeometricGate,
  type PlotKind,
  type PlotState,
  type Sample,
  type Shape,
} from "./types.ts";
import { gateMatches, supportedPolygonRule } from "./plot-math.ts";
import { dependentGates } from "./population-table.ts";

export type GatePlotKind = Exclude<PlotKind, "spectrum"> | "djf" | "proliferation";
export const gatePlotKinds: GatePlotKind[] = ["scatter", "density", "histogram", "contour", "djf", "proliferation"];
export const gatePlotKeys = gatePlotKinds.map((_, i) => "Control+" + (i + 1)).join(" ");

// Only physical Ctrl+1…6 create plots. Alt converts the active plot, and
// editors, other modifiers and composition must keep their own shortcuts.
export function gatePlotShortcut(
  e: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing">,
) {
  if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing || !/^Digit[1-6]$/.test(e.code)) return;
  return gatePlotKinds[Number(e.code.at(-1)) - 1];
}

type Point = [number, number];
type PartitionCopy = {
  kind: "quadrant" | "bi-range";
  point: Point;
  rays?: Extract<Shape, { type: "quadrant" }>["rays"];
};
export type GateCopy = {
  gate: GeometricGate;
  axes: string;
  partition?: PartitionCopy;
  partitionMembers?: { id: string; name: string }[];
  additional?: GateCopy[];
  source?: { sampleId: string; plotId: string; plotName: string };
};

export function signature(p: PlotState, s: Sample) {
  const a = p.settings;
  const channel = (index: number) => {
    const name = s.channels[index]?.name;
    if (!name || s.unavailable_channels?.[index]) return;
    // Repeated channel names are only unambiguous within a sample at the same index.
    return s.channels.some((c, i) => i !== index && c.name === name) ? [name, s.id, index] : name;
  };
  const x = channel(a.x),
    y = p.kind === "histogram" ? null : channel(a.y);
  if (!x || y === undefined || p.kind === "spectrum") return "";
  return JSON.stringify([x, a.x_transform, y === null ? null : [y, a.y_transform]]);
}

const edge = Number.MAX_VALUE;
const partitionId = /^(g.*)_([QM])([0-9]+)$/;
function openShape(shape: Shape) {
  return (
    shape.type === "quadrant" ||
    ((shape.type === "range" || shape.type === "rectangle") &&
      Object.values(shape).some((v) => typeof v === "number" && Math.abs(v) === edge))
  );
}

// Rust partition_gates::interval includes both limits. The last value left of
// the split must be exactly its predecessor, including the interval below 0.
function preceding(value: number) {
  if (value === 0) return -Number.MIN_VALUE;
  const array = new Float64Array([value]),
    bits = new BigUint64Array(array.buffer);
  bits[0] += value < 0 ? 1n : -1n;
  return array[0];
}
const validSplit = (v: number) => Math.abs(v) < edge && preceding(v) > -edge;
function interval(min: number, max: number, at: number, high: boolean) {
  return high ? min === at && max === edge : min === -edge && max === preceding(at);
}
function partitionCopy(p: PlotState, s: Sample, gate: GeometricGate):
  Pick<GateCopy, "partition" | "partitionMembers"> | undefined {
  // Do not infer linkage from names, adjacency or overlapping geometry.
  const match = partitionId.exec(gate.id);
  if (!match || gate.parent_id !== p.population_gate_id) return;
  const quadrant = match[2] === "Q",
    size = quadrant ? 4 : 2;
  if (quadrant && p.kind === "histogram") return;
  const prefix = match[1] + "_" + match[2];
  const group = s.gates.filter((g) => g.id.startsWith(prefix) && /^\d+$/.test(g.id.slice(prefix.length)));
  if (group.length !== size) return;
  const shapes: Shape[] = [];
  const partitionMembers: NonNullable<GateCopy["partitionMembers"]> = [];
  for (let i = 1; i <= size; i++) {
    const peer = group.find((g) => g.id === prefix + i);
    if (
      !peer ||
      !isGeometricGate(peer) ||
      peer.available === false ||
      !peer.dynamic_axes ||
      !supportedPolygonRule(peer, p.kind) ||
      peer.owner_plot_id !== p.id ||
      peer.parent_id !== gate.parent_id ||
      !gateMatches(peer, p.settings)
    )
      return;
    shapes.push(peer.shape);
    partitionMembers.push({id: peer.id, name: peer.name});
  }
  // Positive sides contain the exact threshold. Never reconstruct it from
  // clipped canvas geometry or round it to the displayed axis precision.
  const right = shapes[1];
  if (!quadrant) {
    const left = shapes[0];
    if (
      right.type !== "range" ||
      left.type !== "range" ||
      !validSplit(right.min) ||
      right.max !== edge ||
      !interval(left.min, left.max, right.min, false)
    )
      return;
    return { partitionMembers, partition: { kind: "bi-range", point: [right.min, 0] } };
  }
  if (right.type === "rectangle") {
    const { x_min: x, y_min: y } = right;
    if (
      !validSplit(x) ||
      !validSplit(y) ||
      !shapes.every(
        (shape, i) =>
          shape.type === "rectangle" &&
          interval(shape.x_min, shape.x_max, x, i % 2 === 1) &&
          interval(shape.y_min, shape.y_max, y, i < 2),
      )
    )
      return;
    return { partitionMembers, partition: { kind: "quadrant", point: [x, y] } };
  }
  if (right.type !== "quadrant") return;
  const { center, rays } = right;
  if (
    center.length !== 2 ||
    !center.every(validSplit) ||
    rays.length !== 4 ||
    !rays.every(([x, y], i) => {
      const next = rays[(i + 1) % 4],
        cross = x * next[1] - y * next[0];
      return (
        Number.isFinite(cross) &&
        cross > 0 &&
        Number.isFinite(center[0] + x) &&
        Number.isFinite(center[1] + y)
      );
    })
  )
    return;
  if (
    !shapes.every(
      (shape, part) =>
        shape.type === "quadrant" &&
        shape.part === part &&
        shape.center[0] === center[0] &&
        shape.center[1] === center[1] &&
        shape.rays.length === 4 &&
        shape.rays.every(([x, y], i) => x === rays[i][0] && y === rays[i][1]),
    )
  )
    return;
  return { partitionMembers, partition: { kind: "quadrant", point: [...center], rays: structuredClone(rays) } };
}

export function gateForCopy(p: PlotState, s: Sample): GateCopy | undefined {
  const gate = s.gates.find((g) => g.id === p.selected_gate_id);
  if (
    !gate ||
    gate.available === false ||
    !isGeometricGate(gate) ||
    !gate.dynamic_axes ||
    gate.owner_plot_id !== p.id ||
    !supportedPolygonRule(gate, p.kind) ||
    !gateMatches(gate, p.settings)
  )
    return;
  const axes = signature(p, s);
  if (!axes) return;
  const source = { sampleId: s.id, plotId: p.id, plotName: p.name };
  if (openShape(gate.shape) || partitionId.test(gate.id)) {
    const partition = partitionCopy(p, s, gate);
    return partition ? { gate, axes, source, ...partition } : undefined;
  }
  return { gate, axes, source };
}

// Send the original vertices in their original X/Y order. add_gate stores
// membership rules on the gate, while the destination supplies its own parent.
export function copiedGateInput(plot: PlotState, { gate }: GateCopy): GateInput {
  return {
    plot_id: plot.id,
    name: gate.name + " (copy)",
    parent_id: plot.population_gate_id,
    shape: gate.shape,
    ...(gate.polygon_rule === undefined ? {} : { polygon_rule: gate.polygon_rule }),
  };
}

// A tree or manager row can be unrelated to the plot selection. Copy the
// addressed gate using its owner’s axes, without changing the active gate.
export function gateForRow(sample: Sample, gate: Gate) {
  if (!isGeometricGate(gate) || !sample.gates.includes(gate)) return;
  const owner = sample.plots.find(p => p.id === gate.owner_plot_id);
  if (owner) return gateForCopy({ ...owner, selected_gate_id: gate.id }, sample);
}

// The toolbar and Ctrl+D follow selection. A context-menu hit overrides it,
// including an explicit null (background or title, even with a gate selected).
export function duplicateTarget(plot: PlotState, sample: Sample, id = plot.selected_gate_id) {
  if (id == null) return { kind: "plot" } as const;
  const item = gateForCopy({ ...plot, selected_gate_id: id }, sample);
  if (!item || item.gate.parent_id !== plot.population_gate_id ||
    (plot.kind === "histogram" && item.gate.shape.type !== "range"))
    return { kind: "blocked" } as const;
  return { kind: item.partition ? "group" : "gate", item } as const;
}

export type GateBlock = "unavailable" | "cycle" | "already" | "axes" | "shape" | "sample" | "plot";
export const gateBlockLabel = (reason: GateBlock, zh: boolean) =>
  ({
    unavailable: zh ? "门不可用" : "Gate unavailable",
    cycle: zh ? "门依赖此图" : "Gate depends on this plot",
    already: zh ? "已应用" : "Already applied",
    axes: zh ? "通道或尺度不同" : "Channels or scales differ",
    shape: zh ? "此门不能独立复制" : "Cannot copy this gate independently",
    sample: zh ? "请选择同一样本的图" : "Choose a plot in the same sample",
    plot: zh ? "请选择普通图" : "Choose a standard plot",
  })[reason];

export function appliedGateBlock(gates: Gate[], gate: Gate, plot: PlotState): GateBlock | undefined {
  if (gate.available === false) return "unavailable";
  if (plot.kind === "spectrum") return "plot";
  if (plot.population_gate_id === gate.id) return "already";
  if (dependentGates(gates, plot.id).has(gate.id)) return "cycle";
}

/** A logical gate has no plot of its own. 'Following' starts after the latest
 * plot on which its definition depends. Order follows the worksheet. */
export function gateTargets(sample: Sample, gate: Gate) {
  const plots = sample.plots.filter((p) => p.kind !== "spectrum").sort((a, b) => a.order - b.order);
  const items = plots.map((plot) => ({ plot, blocked: appliedGateBlock(sample.gates, gate, plot) }));
  const owner = plots.findIndex((p) => p.id === gate.owner_plot_id);
  const anchor =
    owner >= 0 ? owner : items.reduce((index, item, i) => (item.blocked === "cycle" ? i : index), -1);
  return items.map((item, i) => ({ ...item, following: i > anchor }));
}

// Match the engine's ordinary_target rules. It also checks references held
// by other samples before committing the entire group as one history entry.
export function canSetPlotPopulations(s: Sample) {
  return !(
    s.control_gate_groups?.length || s.spectral_control || s.ordinary_control ||
    s.compensation_control || s.auto_compensation || s.reference_spectra ||
    s.ordinary_source || s.compensation_source_id || s.plots.some(p=>p.kind==="spectrum")
  );
}

/** Applying a population changes the parents of every dynamic gate on a
 * target plot. Resolve the selected gate's full ancestry before any edit. */
export function allPopulationTargets(sample: Sample, id: string | null, isFit: (plot: string) => boolean,
  hasOverlay: (plot: PlotState) => boolean) {
  if (!canSetPlotPopulations(sample)) return;
  const owners = new Set<string>();
  if (id !== null) {
    const gates = new Map(sample.gates.map(g => [g.id,g]));
    const ancestors = new Set([id]);
    for (const key of ancestors) {
      const gate = gates.get(key);
      if (!gate || gate.available === false) return;
      if (gate.owner_plot_id) owners.add(gate.owner_plot_id);
      for (const ref of [gate.parent_id, gate.logic?.left_id, gate.logic?.right_id])
        if (ref) ancestors.add(ref);
    }
  }
  const ids: string[] = [], dependencies: string[] = [], fits: string[] = [], overlays: string[] = [];
  let unchanged = 0;
  for (const plot of sample.plots) {
    if (isFit(plot.id)) fits.push(plot.name);
    // Overlay configuration is keyed by the original parent. A batch change would orphan it.
    else if (hasOverlay(plot)) overlays.push(plot.name);
    else if (owners.has(plot.id)) dependencies.push(plot.name);
    else if (plot.population_gate_id === id) unchanged++;
    else ids.push(plot.id);
  }
  return {ids, dependencies, fits, overlays, unchanged};
}

export function populationSummary(plan: NonNullable<ReturnType<typeof allPopulationTargets>>, zh: boolean) {
  const {ids, dependencies, fits, overlays, unchanged} = plan;
  const parts = [zh ? "已更新 "+ids.length+" 张图" : "Plots updated "+ids.length];
  if (unchanged) parts.push((zh ? "相同 " : "Unchanged ")+unchanged);
  if (dependencies.length) parts.push((zh ? "跳过依赖图 " : "Skipped dependencies ")+dependencies.length);
  if (fits.length) parts.push((zh ? "跳过拟合图 " : "Skipped fits ")+fits.length);
  if (overlays.length) parts.push((zh ? "跳过叠加图 " : "Skipped overlays ")+overlays.length);
  return parts.join(" · ");
}

export function gateDrop(
  sample: Sample,
  source: PlotState,
  id: string,
  targetSample: string | undefined,
  targetPlot: string | undefined,
  apply: boolean,
): "paste" | "apply" | GateBlock {
  if (targetSample !== sample.id) return "sample";
  const target = sample.plots.find((p) => p.id === targetPlot);
  if (!target || target.id === source.id || target.kind === "spectrum") return "plot";
  const gate = sample.gates.find((g) => g.id === id);
  if (!gate || gate.available === false) return "unavailable";
  if (apply) return appliedGateBlock(sample.gates, gate, target) ?? "apply";
  const item = gateForCopy({ ...source, selected_gate_id: id }, sample);
  if (!item) return "shape";
  const { x, y } = target.settings;
  if (!sample.channels[x] || (target.kind !== "histogram" && !sample.channels[y])) return "axes";
  if (sample.unavailable_channels?.[x] || (target.kind !== "histogram" && sample.unavailable_channels?.[y]))
    return "axes";
  // Two channels in one sample can share a display name.
  if (
    x !== source.settings.x ||
    (target.kind !== "histogram" && y !== source.settings.y) ||
    item.axes !== signature(target, sample)
  )
    return "axes";
  return "paste";
}
