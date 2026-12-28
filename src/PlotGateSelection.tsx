import { useEffect, useMemo, useState } from "react";
import { useGateDeletion } from "./GateManagerDelete";
import { currentPlotGates, resolvePlotSelection } from "./plot-selection";
import type { GateManagerProps } from "./GateManager";
import type { Gate, PlotState, Sample, Workspace } from "./types";

type Context = Pick<GateManagerProps, "busy" | "onRun"> & {
  sample?: Sample;
  active?: PlotState;
  workspace?: Workspace | null;
  fitted: boolean;
  begin: () => void;
  selectSingle: (g: Gate) => void;
  deleteSingle: (g: Gate) => void;
  deselect: () => void;
};

// Transient UI state only. The engine still owns the statistics population,
// event membership, the dependency preview and each atomic history entry.
export function usePlotGateSelection(ctx: Context) {
  const { sample, active, workspace, fitted, busy, onRun } = ctx;
  const [selection, setSelection] = useState<{ sample: Sample; plot?: PlotState; ids: string[] }>();
  const picked = selection && selection.sample === sample && selection.plot === active
    ? selection.ids : undefined;
  useEffect(() => {
    if (selection && !picked) setSelection(undefined);
  }, [selection, picked]);

  const available = useMemo(() => {
    if (!sample || !active || !workspace || fitted) return [];
    const view = workspace.plot_views.find(v => v.sample_id === sample.id && v.id === active.id);
    return currentPlotGates(sample, active, view);
  }, [sample, active, workspace, fitted]);
  const state = useMemo(() => resolvePlotSelection(available, active?.selected_gate_id, picked),
    [available, active, picked]);
  const pick = (ids: string[]) => {
    if (sample) setSelection({ sample, plot: active, ids });
  };
  const deletion = useGateDeletion(
    { sample, samples: workspace?.samples ?? [], busy, onRun },
    () => setSelection(undefined),
  );
  const canSelectAll = !busy && available.length > 0;
  const canRemove = !busy && state.canRemove;
  return {
    ...state,
    picked,
    pick,
    canSelectAll,
    selectAll() {
      if (!canSelectAll) return;
      ctx.begin();
      pick(available.map(g => g.id));
      if (available.length === 1 && available[0].id !== active?.selected_gate_id)
        ctx.selectSingle(available[0]);
    },
    clear() {
      if (busy) return;
      setSelection(undefined);
      if (active?.selected_gate_id || workspace?.selected_gate) ctx.deselect();
    },
    canRemove,
    remove() {
      if (!canRemove) return;
      if (state.ids.length > 1) void deletion.open(state.ids);
      else ctx.deleteSingle(state.gates[0]);
    },
    dialog: deletion.dialog,
  };
}
