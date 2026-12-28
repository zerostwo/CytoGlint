import { namedGateRows, type NamedGateRow } from "./named-gate.ts";
import { copiedGateInput, type GateCopy } from "./gate-transfer.ts";
import { IncompletePaste } from "./home-clipboard.ts";
import type { GateInput, Shape, Workspace } from "./types.ts";

type FitLabel = (sample: string, plot: string) => string | undefined;
type Engine = {
  addPartition?: (plotId: string, kind: "quadrant" | "bi-range", point: [number, number],
    rays: NonNullable<GateCopy["partition"]>["rays"], names: string[]) => Promise<Workspace>;
  addGate: (input: GateInput) => Promise<Workspace>;
  setGate: (id: string, input: {shape: Shape}) => Promise<Workspace>;
};

export function gatePasteReview(workspace: Workspace, item: GateCopy, ids: string[],
  plotId: string | undefined, zh: boolean, fitted?: FitLabel) {
  const rows = namedGateRows(workspace, item, ids, plotId, zh);
  const sourceFit = item.source && fitted?.(item.source.sampleId, item.source.plotId);
  for (const row of rows) {
    if (sourceFit || (row.plot && fitted?.(row.sample.id, row.plot.id))) {
      row.action = "skip";
      row.reason = zh ? "拟合图不能粘贴门" : "Cannot paste gates on fitted plots";
    }
  }
  return {workspace, item, rows, plotId};
}
export type GatePasteReview = ReturnType<typeof gatePasteReview>;

// Only apply a reviewed set of writes. The existing engine records an undo
// entry per sample. On failure report precisely where the acknowledged edits end.
export async function pasteReviewedGate(review: GatePasteReview, workspace: Workspace,
  ids: string[], engine: Engine, zh: boolean, fitted?: FitLabel): Promise<Workspace> {
  const changed = () => new Error(zh ? "粘贴目标已变化，请重新核对。" : "Paste targets changed. Review them again.");
  const {item, plotId} = review;
  if (review.workspace !== workspace || !ids.length || new Set(ids).size !== ids.length) throw changed();
  const reviewed = new Map(review.rows.map(row => [row.sample.id, row]));
  const validate = (row: NamedGateRow) => {
    const old = reviewed.get(row.sample.id);
    if (row.action === "skip" || !row.plot || old?.action !== row.action ||
        old.groupKey !== row.groupKey || old.plot?.id !== row.plot.id || old.gate?.id !== row.gate?.id ||
        (row.action === "replace" && !row.gate)) throw changed();
  };
  // Check the entire selection before mutating anything, including a fit
  // created since the dialog opened. A missing target must never be dropped.
  const rows = gatePasteReview(workspace, item, ids, plotId, zh, fitted).rows;
  if (rows.length !== ids.length) throw changed();
  rows.forEach(validate);
  if (item.partition && rows.some(row => row.action === "add") && !engine.addPartition)
    throw new Error(zh ? "计算引擎不支持新增门组" : "Engine cannot create gate groups");
  let current = workspace;
  for (const [index, row] of rows.entries()) {
    try {
      if (index) {
        const [next] = gatePasteReview(current, item, [row.sample.id], plotId, zh, fitted).rows;
        if (!next) throw changed();
        validate(next);
      }
      if (row.action === "replace") {
        // Preserve local identity, downstream parent links, and display settings.
        current = await engine.setGate(row.gate!.id, {shape:item.gate.shape});
      } else if (item.partition) {
        const { kind, point, rays } = item.partition;
        current = await engine.addPartition!(row.plot!.id, kind, point, rays, item.partitionMembers!.map(m => m.name));
      } else {
        current = await engine.addGate({...copiedGateInput(row.plot!, item), name:item.gate.name});
      }
    } catch (error) {
      if (index) throw new IncompletePaste(current, index, rows.length, error);
      throw error;
    }
  }
  return current;
}
