import type { TemplatePlan, TemplatePreview } from "./template-file";
import type { Sample, Workspace } from "./types";

export const sampleDragType = "application/x-flow-sample";
export const sampleListType = "application/x-flow-samples";

type Scope = { active_id: string | null; samples: readonly { id: string }[] };
type Drag = Pick<DragEvent, "ctrlKey" | "metaKey" | "altKey">;
type Drop = { kind: "quick" | "editor"; ids: string[] } | { kind: "switch"; id: string };

// Never turn a damaged multi-selection into an unintended single-sample replacement.
export function sampleDrop(
  scope: Scope,
  id: string,
  marked: string | undefined,
  keys: Drag,
  localDrag?: string,
): Drop | undefined {
  if (!id || !scope.samples.some((s) => s.id === id)) return;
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
  if (id === localDrag && id !== scope.active_id && scope.samples.some((s) => s.id === scope.active_id))
    return { kind: "switch", id };
}

type PreviewSample = { id: string; plots: readonly unknown[]; gates: readonly unknown[] };

export function matchesSwitchPreview(
  plan: TemplatePlan,
  data: TemplatePreview,
  source: PreviewSample,
  target?: PreviewSample,
) {
  return (
    plan.mode === "replace" &&
    data.mode === plan.mode &&
    plan.targets.length === 1 &&
    data.targets.length === 1 &&
    "source_id" in plan &&
    plan.source_id === source.id &&
    source.id !== target?.id &&
    data.plot_count === source.plots.length &&
    data.gate_count === source.gates.length &&
    data.targets[0].sample_id === plan.targets[0] &&
    target?.id === plan.targets[0] &&
    data.targets[0].plots_before === target.plots.length &&
    data.targets[0].gates_before === target.gates.length
  );
}

// Selection is a separate engine command. If it fails, retain the successfully
// committed view and history, so retrying a switch cannot apply the edit twice.
export async function applyAndSelect<W extends Pick<Workspace, "active_id">>(
  id: Sample["id"],
  apply: () => Promise<W>,
  select: (id: string) => Promise<W>,
): Promise<{ view: W; selected: boolean; failure?: unknown }> {
  const applied = await apply();
  if (applied.active_id === id) return { view: applied, selected: true };
  try {
    const view = await select(id);
    return { view, selected: view.active_id === id };
  } catch (failure) {
    return { view: applied, selected: false, failure };
  }
}
