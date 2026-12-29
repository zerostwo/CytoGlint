import { aliasValues, type ChannelAliases } from "./channel-aliases.ts";
import type { TreeSelection } from "./experiment-hierarchy";
import type { FitRecord } from "./fit-record";
import type { PlotLinks } from "./plot-deletion";
import { treeEdge } from "./tree-placement.ts";
import type { ExperimentHierarchy, Sample, Workspace } from "./types";

export const sampleDragType = "application/x-flow-sample";
export const sampleListType = "application/x-flow-samples";

// A row center is a copy target only for a single, local sample drag. The
// selected samples and the active sample never enlarge the target scope.
// Reserve edges even if the attempted insertion is invalid or a no-op.
export function replacementTargets(
  source: string, target: TreeSelection, hierarchy: ExperimentHierarchy | undefined,
  y: number, height: number,
) {
  if (!source || !(y >= 0 && y <= height) || treeEdge(y, height)) return;
  if (target.kind === "sample") return target.id === source ? undefined : [target.id];
  if (target.kind !== "node") return;
  const node = hierarchy?.nodes.find(n => n.id === target.id);
  if (node?.kind !== "specimen") return;
  return node.sample_ids.filter(id => id !== source);
}

// The engine checks original channels, markers, matrix and analysis structure
// atomically. Working aliases, linked NCF labels and references to old IDs
// live only in the UI.
export function checkReplacement(
  workspace: Pick<Workspace,"samples">, source: string, targets: string[], aliases: ChannelAliases,
  links: PlotLinks & { records?: readonly FitRecord[] }, zh: boolean,
) {
  const byId = new Map(workspace.samples.map(s => [s.id, s]));
  const donor = byId.get(source), affected = new Set(targets);
  if (!donor || !affected.size || affected.has(source) || affected.size !== targets.length ||
      targets.some(id => !byId.has(id)))
    throw Error(zh ? "请选择来源以外的目标样本。" : "Choose a target sample other than the source.");

  // Exclude channels used only by post gain. Each target keeps its own gains.
  const matrix = new Set(donor.compensation_state?.channels);
  const used = new Set(matrix);
  for (const plot of donor.plots) used.add(plot.settings.x).add(plot.settings.y);
  for (const gate of donor.gates) if ("shape" in gate && gate.shape) used.add(gate.x).add(gate.y);
  const from = aliasValues(aliases, donor);
  for (const id of targets) {
    const target = byId.get(id)!;
    const to = aliasValues(aliases, target);
    const indices = new Map<string, number>();
    target.channels.forEach((c, i) => indices.set(c.name, indices.has(c.name) ? -1 : i));
    for (const i of used) {
      const channel = donor.channels[i];
      if (!channel) continue; // Invalid source indices are diagnosed by the engine.
      const j = indices.get(channel.name);
      const name = matrix.has(i) ? (zh ? "补偿通道" : "compensation channel") : (zh ? "通道" : "channel");
      if (j === undefined || j < 0) throw Error(
        (zh ? name + (j === undefined ? "缺失" : "不唯一")
          : (j === undefined ? "Missing " : "Ambiguous ") + name) + " · " + target.name + " · " + channel.name);
      const other = target.channels[j];
      const mismatch = channel.label !== other.label;
      const before = mismatch ? channel.label : from.get(i) ?? channel.label;
      const after = mismatch ? other.label : to.get(j) ?? other.label;
      if (before !== after) throw Error(
        (mismatch ? (zh ? name + "标记不匹配" : "Marker labels differ on " + name)
          : (zh ? "通道别名不一致，请核对采集设置" : "Channel aliases differ. Review cytometer settings")) +
        " · " + target.name + " · " + channel.name + " · " + (before || "—") + " ≠ " + (after || "—"));
    }
  }

  if (links.records?.some(f => affected.has(f.input.sample_id)))
    throw Error(zh ? "请先检查目标样本的拟合记录。" : "Review fits on the target samples first.");
  if (links.overlay) for (const owner of workspace.samples) for (const plot of owner.plots) {
    const overlay = links.overlay(owner, plot);
    if (overlay && (affected.has(owner.id) || overlay.layers.some(layer => {
      const [id, gate, variant] = JSON.parse(layer.id);
      return affected.has(id) && (gate || variant);
    }))) throw Error(zh ? "请先检查关联目标图或门的叠图。" : "Review overlays linked to target plots or gates first.");
  }
  const layouts = [...(links.reports?.items ?? []), ...(links.scope?.manual?.items ?? [])];
  if (layouts.some(doc => doc.layout.pages.some(page => page.some(item =>
    affected.has(item.ownerId ?? doc.id) &&
    (item.kind === "plot" || item.kind === "plotStats" || item.kind === "fit" || item.gateRows?.length)))) ||
      links.scope?.rules?.some(r => r.options.selection?.plots?.some(k => affected.has(JSON.parse(k)[0]))))
    throw Error(zh ? "请先检查引用目标图或门的报告。" : "Review reports linked to target plots or gates first.");
}

type Scope = { samples: readonly Pick<Sample,"id">[] };
type Drag = Pick<DragEvent, "ctrlKey" | "metaKey" | "altKey">;
type Drop = { kind: "quick" | "editor"; ids: string[] };

// Canvas drops are only for overlays. A plain drop must never apply the
// current analysis in the opposite direction to the dragged sample.
export function sampleDrop(
  scope: Scope,
  id: string,
  marked: string | undefined,
  keys: Drag,
  localDrag: string | undefined,
): Drop | undefined {
  if (!id || localDrag !== id || !scope.samples.some((s) => s.id === id)) return;
  let ids = [id];
  if (marked !== undefined) {
    let selection: unknown;
    try {
      selection = JSON.parse(marked);
    } catch {
      return;
    }
    if (
      !Array.isArray(selection) ||
      selection.length < 2 ||
      selection.length > scope.samples.length ||
      !selection.includes(id)
    )
      return;
    const selected = new Set(selection);
    ids = scope.samples.filter((s) => selected.has(s.id)).map((s) => s.id);
    if (ids.length !== selection.length) return;
  }
  if (keys.ctrlKey || keys.metaKey) return { kind: "quick", ids };
  if (keys.altKey || ids.length > 1) return { kind: "editor", ids };
}
