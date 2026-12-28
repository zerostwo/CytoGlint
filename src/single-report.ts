import { reportView } from "./report-batch.ts";
import { reportPlotKey } from "./report-bindings.ts";
import { choosePlots } from "./report-selection.ts";
import type { ScopeOptions } from "./scope-layout";
import type { Sample, Workspace } from "./types";

// Automatic sample layouts are built from successfully captured plots. Check
// their requested inputs too, so missing tiles cannot silently disappear.
export function missingAutoSource(w: Workspace, sample: Sample, options: ScopeOptions, captured: string[]) {
  if (options.gains) {
    const gain = sample.native_acquisition?.channel_gains;
    if (gain?.status !== "decoded" || !Object.keys(gain.value).length) return true;
  }
  if (options.matrix) {
    const state = sample.compensation_state;
    if (state?.method !== "compensation" || !state.channels.length ||
      state.matrix.length !== state.channels.length || state.matrix.some(row=>row.length!==state.channels.length)) return true;
  }
  if (!options.plots) return false;
  const chosen = choosePlots(sample, options.selection);
  const present = new Set(captured);
  if (options.selection?.plots?.some(key=>!chosen(key) || !present.has(key))) return true;
  return sample.plots.some(plot=>{
    const key = reportPlotKey(sample.id,plot.id);
    return !!chosen(key) && (!present.has(key) || !reportView(w,sample,plot));
  });
}
